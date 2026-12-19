/**
 * One-time migration of pre-release SillyAtelier data (ex "Krea2Gen" names).
 *
 * Shipped with the relay plugin but dependency-free so a standalone CLI
 * (`tools/migrate-legacy.mjs`) drives the same code against a SillyTavern
 * user directory while SillyTavern is stopped.
 *
 * What it moves:
 *   user/images/Krea2Gen        -> user/images/SillyAtelier
 *   user/images/krea2refs       -> user/images/SillyAtelier-refs   (plain dirs only;
 *                                  a symlink/junction is left alone for the user
 *                                  to re-point, and ref paths are then not rewritten)
 *   every *.jsonl under chats/ and group chats/:
 *       "/user/images/Krea2Gen/"    -> "/user/images/SillyAtelier/"
 *       "/user/images/krea2refs/"   -> "/user/images/SillyAtelier-refs/"
 *       chat_metadata.krea2_refs    -> chat_metadata.sillyatelier_refs
 *   settings.json: extension_settings.krea2_gen -> .sillyatelier (same merge rule
 *   as config.js#migrateLegacySettings) and the same path rewrites.
 *
 * Every changed file gets a `<file>.pre-sillyatelier.bak` next to it (written
 * once, never overwritten). Running the migration again is a no-op.
 */
import fs from 'node:fs';
import path from 'node:path';

export const IMAGE_DIR = 'SillyAtelier';
export const LEGACY_IMAGE_DIR = 'Krea2Gen';
export const REF_DIR = 'SillyAtelier-refs';
export const LEGACY_REF_DIR = 'krea2refs';
export const META_KEY = 'sillyatelier_refs';
export const LEGACY_META_KEY = 'krea2_refs';
export const SETTINGS_KEY = 'sillyatelier';
export const LEGACY_SETTINGS_KEY = 'krea2_gen';

const IMAGE_PAIR = [`/user/images/${LEGACY_IMAGE_DIR}/`, `/user/images/${IMAGE_DIR}/`];
const REF_PAIR = [`/user/images/${LEGACY_REF_DIR}/`, `/user/images/${REF_DIR}/`];

/**
 * Rewrite the pre-release user-images paths inside one string.
 * @param {string} value
 * @param {{refs?: boolean}} [options] refs: also rewrite the reference-folder path
 */
export function rewritePathString(value, { refs = true } = {}) {
    let out = String(value).split(IMAGE_PAIR[0]).join(IMAGE_PAIR[1]);
    if (refs) {
        out = out.split(REF_PAIR[0]).join(REF_PAIR[1]);
    }
    return out;
}

/**
 * Recursively rewrite a parsed JSON value in place: path strings and the
 * legacy chat-metadata key.
 * @param {any} node
 * @param {{refs?: boolean}} options
 * @param {{changed: boolean}} state
 * @returns {any}
 */
function walkRewrite(node, options, state) {
    if (typeof node === 'string') {
        const next = rewritePathString(node, options);
        if (next !== node) {
            state.changed = true;
            return next;
        }
        return node;
    }
    if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) {
            node[i] = walkRewrite(node[i], options, state);
        }
        return node;
    }
    if (node && typeof node === 'object') {
        for (const key of Object.keys(node)) {
            const next = walkRewrite(node[key], options, state);
            if (next !== node[key]) {
                node[key] = next;
            }
        }
        if (Object.prototype.hasOwnProperty.call(node, LEGACY_META_KEY)) {
            if (!Object.prototype.hasOwnProperty.call(node, META_KEY)) {
                node[META_KEY] = node[LEGACY_META_KEY];
            }
            delete node[LEGACY_META_KEY];
            state.changed = true;
        }
        return node;
    }
    return node;
}

/**
 * Migrate one parsed chat object (a JSONL line). Mutates it in place.
 * @param {any} entry
 * @param {{refs?: boolean}} [options]
 * @returns {boolean} true when anything changed
 */
export function migrateChatEntry(entry, options = {}) {
    const state = { changed: false };
    walkRewrite(entry, options, state);
    return state.changed;
}

/**
 * Migrate one JSONL line; unchanged lines are returned byte-identical.
 * @param {string} line
 * @param {{refs?: boolean}} [options]
 * @returns {{line: string, changed: boolean, invalid?: boolean}}
 */
export function migrateChatLine(line, options = {}) {
    if (!String(line || '').trim()) {
        return { line, changed: false };
    }
    let parsed;
    try {
        parsed = JSON.parse(line);
    }
    catch {
        return { line, changed: false, invalid: true };
    }
    if (!migrateChatEntry(parsed, options)) {
        return { line, changed: false };
    }
    return { line: JSON.stringify(parsed), changed: true };
}

/**
 * Migrate a parsed settings.json object in place. Same merge rule as
 * config.js#migrateLegacySettings, plus the path rewrites.
 * @param {any} settings
 * @param {{refs?: boolean}} [options]
 * @returns {boolean} true when anything changed
 */
export function migrateSettingsObject(settings, options = {}) {
    if (!settings || typeof settings !== 'object') {
        return false;
    }
    let changed = false;
    const ext = settings.extension_settings;
    if (ext && typeof ext === 'object' && !Array.isArray(ext)
        && ext[LEGACY_SETTINGS_KEY] && typeof ext[LEGACY_SETTINGS_KEY] === 'object'
        && !Array.isArray(ext[LEGACY_SETTINGS_KEY])) {
        const legacy = ext[LEGACY_SETTINGS_KEY];
        const current = ext[SETTINGS_KEY];
        if (!current || typeof current !== 'object' || Array.isArray(current)) {
            ext[SETTINGS_KEY] = legacy;
        }
        else {
            for (const [key, value] of Object.entries(legacy)) {
                if (!(key in current)) {
                    current[key] = value;
                }
            }
        }
        delete ext[LEGACY_SETTINGS_KEY];
        changed = true;
    }
    const state = { changed: false };
    walkRewrite(settings, options, state);
    return changed || state.changed;
}

/**
 * Move every entry of `from` into `to` under userImages, then remove the empty
 * source folder. A symlink or NTFS junction is never moved — its target lives
 * elsewhere and re-pointing it is a manual, install-specific step.
 * @param {string} userImages Absolute user/images directory
 * @param {string} from legacy folder name
 * @param {string} to new folder name
 * @param {{dryRun?: boolean}} [options]
 */
export function migrateDirectory(userImages, from, to, { dryRun = false } = {}) {
    const src = path.join(userImages, from);
    const dst = path.join(userImages, to);
    let stat;
    try {
        stat = fs.lstatSync(src);
    }
    catch {
        return { from, to, status: 'absent', moved: 0, conflicts: [] };
    }
    if (stat.isSymbolicLink()) {
        return { from, to, status: 'link', moved: 0, conflicts: [] };
    }
    if (!stat.isDirectory()) {
        return { from, to, status: 'not-directory', moved: 0, conflicts: [] };
    }
    const names = fs.readdirSync(src);
    if (dryRun) {
        return { from, to, status: 'moved', dryRun: true, moved: names.length, conflicts: [] };
    }
    fs.mkdirSync(dst, { recursive: true });
    let moved = 0;
    /** @type {string[]} */
    const conflicts = [];
    for (const name of names) {
        const s = path.join(src, name);
        const d = path.join(dst, name);
        if (fs.existsSync(d)) {
            conflicts.push(name);
            continue;
        }
        fs.renameSync(s, d);
        moved += 1;
    }
    let removed = false;
    try {
        if (!fs.readdirSync(src).length) {
            fs.rmdirSync(src);
            removed = true;
        }
    }
    catch {
        removed = false;
    }
    return { from, to, status: 'moved', moved, conflicts, removedSource: removed };
}

/** @param {string} dir @returns {string[]} every *.jsonl below dir */
function listChatFiles(dir) {
    if (!dir || !fs.existsSync(dir)) {
        return [];
    }
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...listChatFiles(full));
        }
        else if (entry.isFile() && entry.name.toLowerCase().endsWith('.jsonl')) {
            out.push(full);
        }
    }
    return out;
}

/**
 * Rewrite every chat file under chats/ and group chats/.
 * @param {{chats?: string, groupChats?: string}} dirs
 * @param {{refs?: boolean}} options
 * @param {{dryRun?: boolean}} [runOptions]
 */
export function migrateChatFiles(dirs, options, { dryRun = false } = {}) {
    const files = [...listChatFiles(dirs.chats || ''), ...listChatFiles(dirs.groupChats || '')];
    let scanned = 0;
    let changedFiles = 0;
    let changedLines = 0;
    let invalidLines = 0;
    /** @type {string[]} */
    const backups = [];
    for (const file of files) {
        scanned += 1;
        const text = fs.readFileSync(file, 'utf8');
        const lines = text.split('\n');
        let any = false;
        const out = lines.map((line) => {
            const result = migrateChatLine(line, options);
            if (result.invalid) {
                invalidLines += 1;
            }
            if (result.changed) {
                any = true;
                changedLines += 1;
            }
            return result.line;
        });
        if (!any) {
            continue;
        }
        changedFiles += 1;
        if (dryRun) {
            continue;
        }
        const backup = `${file}.pre-sillyatelier.bak`;
        if (!fs.existsSync(backup)) {
            fs.copyFileSync(file, backup);
        }
        backups.push(backup);
        fs.writeFileSync(file, out.join('\n'), 'utf8');
    }
    return { scanned, changedFiles, changedLines, invalidLines, backups };
}

/**
 * Migrate settings.json (extension-settings key + image path strings).
 * @param {string} settingsFile
 * @param {{refs?: boolean}} options
 * @param {{dryRun?: boolean}} [runOptions]
 */
export function migrateSettingsFile(settingsFile, options, { dryRun = false } = {}) {
    if (!settingsFile || !fs.existsSync(settingsFile)) {
        return { status: 'absent', changed: false, backup: null };
    }
    let parsed;
    try {
        parsed = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    }
    catch {
        return { status: 'unparseable', changed: false, backup: null };
    }
    const changed = migrateSettingsObject(parsed, options);
    let backup = null;
    if (changed && !dryRun) {
        backup = `${settingsFile}.pre-sillyatelier.bak`;
        if (!fs.existsSync(backup)) {
            fs.copyFileSync(settingsFile, backup);
        }
        fs.writeFileSync(settingsFile, JSON.stringify(parsed, null, 4), 'utf8');
    }
    return { status: 'ok', changed, backup };
}

/**
 * Full migration for one SillyTavern user directory.
 * @param {{root: string, userImages: string, chats?: string, groupChats?: string, settingsFile?: string}} paths
 * @param {{dryRun?: boolean}} [options]
 */
export function migrateUserData(paths, { dryRun = false } = {}) {
    const notes = [];
    if (!paths?.userImages) {
        throw new Error('migrate: userImages directory is required');
    }
    const images = migrateDirectory(paths.userImages, LEGACY_IMAGE_DIR, IMAGE_DIR, { dryRun });
    const refs = migrateDirectory(paths.userImages, LEGACY_REF_DIR, REF_DIR, { dryRun });
    if (refs.status === 'link') {
        notes.push(`user/images/${LEGACY_REF_DIR} is a symlink/junction — left in place and reference paths were not rewritten; re-create the junction for ${REF_DIR} and re-run later.`);
    }
    const refsRewritable = refs.status !== 'link' && refs.status !== 'not-directory';
    const chatOptions = { refs: refsRewritable };
    const chats = migrateChatFiles(
        { chats: paths.chats, groupChats: paths.groupChats },
        chatOptions,
        { dryRun },
    );
    const settingsFile = paths.settingsFile || (paths.root ? path.join(paths.root, 'settings.json') : '');
    const settings = migrateSettingsFile(settingsFile, chatOptions, { dryRun });
    const changed = images.status === 'moved'
        || refs.status === 'moved'
        || chats.changedFiles > 0
        || settings.changed;
    return { dryRun, changed, images, refs, chats, settings, notes };
}
