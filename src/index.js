import path from 'node:path';
import { Client, Events, PermissionFlags } from '@fluxerjs/core';
import { getVoiceManager } from '@fluxerjs/voice';
import { config } from './config.js';
import { elapsed } from './format.js';
import { Meeting, Processor } from './meeting.js';
import { Settings } from './settings.js';
import { MeetingStore } from './store.js';
import { summariesEnabled } from './summarize.js';
import { ensureModel } from './transcribe.js';

if (!config.instanceUrl || !config.botToken) {
  console.error('Set FLUXER_INSTANCE_URL and FLUXER_BOT_TOKEN in .env');
  process.exit(1);
}

const root = path.join(config.dataDir, 'meetings');
const client = await Client.fromDiscovery(config.instanceUrl);
const voice = getVoiceManager(client); // before login, so it sees who is already in voice
const meetings = new Map(); // guild id -> Meeting, or null while one is starting

const settings = await new Settings(config.dataDir).load();

const HELP = [
  `**${config.command} start [title]**: join your voice channel and start transcribing`,
  `**${config.command} stop**: stop and post the notes`,
  `**${config.command} status**: show what is being recorded`,
  `**${config.command} channel #channel**: choose where notes are posted (\`off\` = where the meeting was started)`,
].join('\n');

async function start(message, title) {
  const { guildId } = message;
  if (meetings.has(guildId)) return message.reply(`I'm already recording. Use \`${config.command} stop\` first.`);
  const channelId = voice.getVoiceChannelId(guildId, message.author.id);
  if (!channelId) return message.reply('Join a voice channel first, then try again.');

  meetings.set(guildId, null);
  try {
    const channel = await client.channels.fetch(channelId);
    const store = await MeetingStore.create(root, {
      guildId,
      channelId,
      textChannelId: message.channelId,
      title: title.slice(0, 100) || `${channel.name ?? 'Voice'} meeting`,
      startedAt: Date.now(),
    });
    const meeting = new Meeting({ client, voice, channel, store, settings, onEnd: () => meetings.delete(guildId) });
    try {
      await meeting.start();
    } catch (err) {
      await store.update({ state: 'done', error: err.message });
      throw err;
    }
    meetings.set(guildId, meeting);
  } catch (err) {
    meetings.delete(guildId);
    console.error('could not start', err);
    return message.reply(`I couldn't join <#${channelId}>. Check that I can view it and connect to it.`);
  }

  const notice =
    `🔴 **Recording <#${channelId}>.** Everything said there is being transcribed` +
    `${summariesEnabled ? ' and summarized by AI (Anthropic)' : ''}. ` +
    `If you don't want to be recorded, please mute or leave. \`${config.command} stop\` ends it.`;
  await message.reply(notice);
  // Tell the people in the voice channel too, if the command was typed elsewhere.
  if (channelId !== message.channelId) {
    await client.channels.send(channelId, { content: notice }).catch(() => {});
  }
}

async function setNotesChannel(message, target) {
  const { guildId } = message;
  const current = settings.notesChannel(guildId);
  if (!target) {
    return message.reply(
      current ? `Notes are posted in <#${current}>.` : 'Notes are posted in the channel where the meeting was started.',
    );
  }

  // Otherwise anyone could redirect everybody's meeting notes.
  const guild = await client.guilds.resolve(guildId);
  const member = await guild.members.resolve(message.author.id);
  if (guild.ownerId !== member.id && !member.permissions.has(PermissionFlags.ManageGuild)) {
    return message.reply('You need the Manage Community permission to change that.');
  }

  if (target.toLowerCase() === 'off') {
    await settings.setNotesChannel(guildId, null);
    return message.reply('Notes will be posted in the channel where the meeting was started.');
  }
  const channelId = target.match(/^(?:<#)?(\d+)>?$/)?.[1];
  const channel = channelId && (await client.channels.fetch(channelId).catch(() => null));
  if (!channel || channel.guildId !== guildId) {
    return message.reply(`I can't find that channel. Pick it from the list after typing #, like \`${config.command} channel #notes\`.`);
  }
  // Posting is the only reliable check that posting works.
  try {
    await client.channels.send(channelId, { content: '📝 Meeting notes will be posted here.' });
  } catch (err) {
    console.warn(`cannot post in ${channelId}: ${err.message}`);
    return message.reply(`I can't post in <#${channelId}>. Give me View Channels, Send Messages and Attach Files there.`);
  }
  await settings.setNotesChannel(guildId, channelId);
  return message.reply(`Notes will be posted in <#${channelId}>.`);
}

async function handle(message) {
  if (message.author.bot || !message.guildId) return;
  const [command, action = 'help', ...rest] = message.content.trim().split(/\s+/);
  if (command.toLowerCase() !== config.command) return;

  const meeting = meetings.get(message.guildId);
  switch (action.toLowerCase()) {
    case 'start':
      return start(message, rest.join(' '));
    case 'stop':
      if (!meeting) return message.reply("I'm not recording.");
      return meeting.stop();
    case 'status':
      if (!meeting) return message.reply("I'm not recording.");
      return message.reply(
        `🔴 Recording **${meeting.store.meta.title}** in <#${meeting.channel.id}> ` +
          `for ${elapsed(Date.now() - meeting.store.meta.startedAt)}. ` +
          `Clips waiting to be transcribed: ${(await meeting.store.pending()).length}.`,
      );
    case 'channel':
      return setNotesChannel(message, rest[0]);
    default:
      return message.reply(HELP);
  }
}

async function resumeUnfinished(stores) {
  for (const store of stores) {
    console.log(`finishing interrupted meeting ${store.dir}`);
    try {
      await new Processor(client, store, { settings }).finish();
    } catch (err) {
      console.error(`could not finish ${store.dir}`, err);
    }
  }
}

client.on(Events.MessageCreate, (message) => {
  handle(message).catch((err) => console.error('command failed', err));
});
client.on(Events.Error, (err) => console.error('client error', err));

const interrupted = await MeetingStore.unfinished(root); // listed before new ones can start
client.once(Events.Ready, () => {
  console.log(`ready as ${client.user?.username}; AI summaries ${summariesEnabled ? 'on' : 'off'}`);
  resumeUnfinished(interrupted);
});

// Before login, so no meeting can start while transcription is impossible.
await ensureModel();

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  await Promise.allSettled([...meetings.values()].filter(Boolean).map((m) => m.suspend()));
  await client.destroy().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await client.login(config.botToken);
