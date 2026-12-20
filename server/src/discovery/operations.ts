import { existsSync } from 'node:fs';
import path from 'node:path';
import { backupDiscoveryDatabase, openDiscoveryDatabase, restoreDiscoveryDatabase } from './storage.js';

async function main(args: string[]): Promise<void> {
  const [operation, first, second, extra] = args;
  if (extra || !first || !second || !['backup', 'restore'].includes(operation ?? '')) {
    throw new Error('Usage: discovery:backup -- backup <data-directory> <new-backup-file> | restore <backup-file> <fresh-data-directory>');
  }
  if (operation === 'backup') {
    if (!existsSync(path.join(first, 'discovery', 'discovery.sqlite'))) {
      throw new Error('Discovery database does not exist in the supplied data directory.');
    }
    const db = openDiscoveryDatabase(first);
    try {
      await backupDiscoveryDatabase(db, second);
    } finally {
      db.close();
    }
    console.log('Discovery database backup created.');
  } else {
    await restoreDiscoveryDatabase(first, second);
    console.log('Discovery database restored to a fresh data directory.');
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Error ? error.message : 'Discovery database operation failed.');
  process.exitCode = 1;
});
