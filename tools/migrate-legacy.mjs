#!/usr/bin/env node
/**
 * Standalone driver for the pre-release SillyAtelier data migration.
 *
 *   node tools/migrate-legacy.mjs <SillyTavern user directory> [--dry-run]
 *
 * <SillyTavern user directory> is the per-user folder (for example
 * `<SillyTavern>/data/default-user`): it contains `user/images/`, `chats/`,
 * `group chats/` and `settings.json`. Stop SillyTavern first (it caches chats
 * and settings in memory and would write them back over the migration).
 *
 * The same migration runs automatically from the relay plugin's
 * `POST /api/plugins/sillyatelier-relay/migrate` route when the plugin is
 * installed; this CLI is for installs without the plugin.
 *
 * Options:
 *   --dry-run     report what would change, touch nothing
 *   --user-images <dir>  override <root>/user/images
 *   --chats <dir>        override <root>/chats
 *   --group-chats <dir>  override <root>/group chats
 *   --settings <file>    override <root>/settings.json
 */
import path from 'node:path';
import process from 'node:process';
import { migrateUserData } from '../server-plugin/sillyatelier-relay/migrate.mjs';

function parseArgs(argv) {
    const args = { root: '', dryRun: false, overrides: {} };
    const need = (index, flag) => {
        const value = argv[index + 1];
        if (!value) {
            throw new Error(`${flag} needs a path`);
        }
        return value;
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--dry-run') {
            args.dryRun = true;
        }
        else if (arg === '--user-images') {
            args.overrides.userImages = path.resolve(need(i, arg));
            i += 1;
        }
        else if (arg === '--chats') {
            args.overrides.chats = path.resolve(need(i, arg));
            i += 1;
        }
        else if (arg === '--group-chats') {
            args.overrides.groupChats = path.resolve(need(i, arg));
            i += 1;
        }
        else if (arg === '--settings') {
            args.overrides.settingsFile = path.resolve(need(i, arg));
            i += 1;
        }
        else if (arg === '--help' || arg === '-h') {
            console.log('Usage: node tools/migrate-legacy.mjs <SillyTavern user directory> [--dry-run]');
            process.exit(0);
        }
        else if (!arg.startsWith('-') && !args.root) {
            args.root = path.resolve(arg);
        }
        else {
            throw new Error(`unknown argument: ${arg}`);
        }
    }
    if (!args.root) {
        throw new Error('a SillyTavern user directory is required (e.g. data/default-user)');
    }
    return args;
}

function main() {
    let args;
    try {
        args = parseArgs(process.argv.slice(2));
    }
    catch (error) {
        console.error(String(error?.message ?? error));
        process.exit(2);
    }
    const summary = migrateUserData({
        root: args.root,
        userImages: args.overrides.userImages ?? path.join(args.root, 'user', 'images'),
        chats: args.overrides.chats ?? path.join(args.root, 'chats'),
        groupChats: args.overrides.groupChats ?? path.join(args.root, 'group chats'),
        settingsFile: args.overrides.settingsFile ?? path.join(args.root, 'settings.json'),
    }, { dryRun: args.dryRun });

    const mode = args.dryRun ? 'DRY RUN' : 'migrated';
    console.log(`SillyAtelier legacy data migration (${mode}) for ${args.root}`);
    for (const key of ['images', 'refs']) {
        const item = summary[key];
        console.log(`  ${item.from} -> ${item.to}: ${item.status}`
            + (item.status === 'moved' ? ` (${item.moved} moved${item.conflicts?.length ? `, ${item.conflicts.length} kept in place (target exists)` : ''})` : ''));
    }
    console.log(`  chats: ${summary.chats.scanned} scanned, ${summary.chats.changedFiles} file(s) changed, ${summary.chats.changedLines} line(s) rewritten`
        + (summary.chats.invalidLines ? `, ${summary.chats.invalidLines} unparseable line(s) skipped` : ''));
    console.log(`  settings.json: ${summary.settings.status}, ${summary.settings.changed ? 'changed' : 'unchanged'}`);
    for (const note of summary.notes) {
        console.log(`  note: ${note}`);
    }
    console.log(summary.changed ? `  result: ${args.dryRun ? 'changes pending' : 'done'}` : '  result: nothing to migrate');
}

main();
