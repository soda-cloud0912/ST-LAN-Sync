// 把服务端组件复制到酒馆 plugins/lan-sync/
// 用法（在酒馆根目录）：node data/default-user/extensions/ST-LAN-Sync/server-plugin/install.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let root = process.cwd();
for (let d = here; d !== path.dirname(d); d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'server.js')) && fs.existsSync(path.join(d, 'plugins'))) { root = d; break; }
}
if (!fs.existsSync(path.join(root, 'server.js'))) {
    console.error('未找到酒馆根目录，请在 SillyTavern 根目录下运行。');
    process.exit(1);
}
const target = path.join(root, 'plugins', 'lan-sync');
fs.mkdirSync(target, { recursive: true });
fs.copyFileSync(path.join(here, 'index.mjs'), path.join(target, 'index.mjs'));
console.log('已安装到', target);
console.log('请确认 config.yaml 中 enableServerPlugins: true，然后重启酒馆。');
