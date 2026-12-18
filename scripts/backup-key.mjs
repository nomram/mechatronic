// Makes a backup key:  node scripts/backup-key.mjs      Prints it ONCE. Put it in GitHub (Settings > Secrets > Actions > BACKUP_KEY) AND in the
// administrators' password manager: without it the backups cannot be opened, and nobody (not even we) can recover it.
import { newKey } from '../modules/backup-format.js';
console.log(newKey());
