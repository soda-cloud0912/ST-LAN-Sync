import fs from 'node:fs';
import path from 'node:path';

export const info = {
    id: 'lan-sync',
    name: 'LAN Sync',
    description: '为局域网多设备同步提供轻量的文件修改时间查询。',
};

function statOf(file) {
    try {
        const s = fs.statSync(file);
        return { mtime: s.mtimeMs, size: s.size };
    } catch {
        return null;
    }
}

function under(parent, child) {
    const rel = path.relative(parent, child);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export async function init(router) {
    router.get('/ping', (_req, res) => res.send({ ok: true, version: 1 }));

    router.get('/stat', (req, res) => {
        try {
            const dirs = req.user?.directories;
            if (!dirs) return res.sendStatus(403);
            let chat = null;
            const { avatar, file, group } = req.query;
            if (group) {
                const p = path.join(dirs.groupChats, path.basename(String(group)) + '.jsonl');
                if (under(dirs.groupChats, p)) chat = statOf(p);
            } else if (avatar && file) {
                const dir = path.join(dirs.chats, path.basename(String(avatar)).replace(/\.png$/i, ''));
                const p = path.join(dir, path.basename(String(file)) + '.jsonl');
                if (under(dirs.chats, p)) chat = statOf(p);
            }
            const settings = statOf(path.join(dirs.root, 'settings.json'));
            res.send({ chat, settings });
        } catch (e) {
            console.error('[lan-sync]', e);
            res.sendStatus(500);
        }
    });
}

export default { info, init };
