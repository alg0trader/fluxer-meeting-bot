import fs from 'node:fs/promises';
import path from 'node:path';

/** Per-community settings, kept in one small JSON file. */
export class Settings {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'settings.json');
    this.guilds = {};
  }

  async load() {
    try {
      this.guilds = JSON.parse(await fs.readFile(this.file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    return this;
  }

  notesChannel(guildId) {
    return this.guilds[guildId]?.notesChannelId ?? null;
  }

  async setNotesChannel(guildId, notesChannelId) {
    this.guilds[guildId] = { ...this.guilds[guildId], notesChannelId };
    await fs.writeFile(`${this.file}.tmp`, JSON.stringify(this.guilds, null, 2));
    await fs.rename(`${this.file}.tmp`, this.file);
  }
}
