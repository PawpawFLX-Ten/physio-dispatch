# 人体任务图

点肌肉管理任务，长按看深层。拖动三维人体上的蓝点，观察关节和肌群在一个动作中如何配合。

[打开在线演示](https://physio.pawpawmaster.com/) · [使用说明](docs/人体任务图使用说明.md) · [Cloudflare 部署](docs/Cloudflare部署.md)

![模拟数据：肌肉快捷菜单、拖动小腿屈膝、全身深蹲联动](docs/body-map-mobile.png)

## 用法

- **人体与任务**：42 个部位，共 82 个左右侧或中线位置。点肌肉或序号，选标记、按摩、松解、牵伸、训练即保存。可按名称和拼音首字母添加，编辑时长和顺序，勾选完成，删除或撤销。
- **常见病症**：选择 8 个主题中的一个，查看相关部位和解剖联系。点模型字母可在同一位置选任务或看肌肉演示。浏览和演示不会自动添加任务。
- **逐层观察**：长按肌肉隐藏这一层，再点下方露出的肌肉。可逐层恢复或一次还原。隐藏只影响本机视图。
- **肌肉演示**：36 块肌肉或肌群、12 组双向动作。橙色表示拉长，绿色表示缩短。拖动肢体控制动作，拖空白处旋转。点联动肌名切换主角，或关闭联动单独观察。
- **全身联动**：深蹲、髋铰链、双臂上举。去程与回程分别展示拉长制动、缩短驱动和稳定作用。点肌名查看它在当前阶段的作用。

当前在线版是公开演示，使用同一份共享清单，所有访问者都能查看和修改，仅使用虚构数据。局域网版和在线版各自保存数据。

## 本地运行

使用 Node.js 22 或更高版本。

```bash
npm ci
npm run dev
```

开发地址为 `http://127.0.0.1:5173/`。也可以构建后由一个服务同时提供页面和接口：

```bash
npm run build
npm start
```

打开 `http://127.0.0.1:8787/`，同一局域网内的手机使用终端打印的地址。可用 `HOST`、`PORT` 调整监听地址，`TLS_KEY`、`TLS_CERT` 指定 HTTPS 证书。另有 [启动脚本](scripts/start-clinic.sh) 和 [systemd 安装脚本](scripts/install-user-systemd.sh)。

## 数据与同步

- `GET /api/body-tasks?deviceId=…` 读取清单，`PUT` 提交 `{ expectedVersion, items }`。新清单版本为 `null`，写入成功会返回新版本。过期的写入返回 409，页面自动重读。`deviceId` 是每次打开页面生成的随机同步标识。
- 每项仅保存 `targetId`、`side`、`technique`、`seconds`、`done` 和可选的 `conditionId`，按数组顺序排列。支持跨天保留，清空后可撤销最近一次操作。
- 本地版使用 SSE、`data/clinic.json` 的 `bodyTasks` 字段和 `data/backups/` 自动备份，可用 `DATA_DIR` 改目录或用 `BACKUP_MIRROR_DIR` 镜像备份。云端使用 WebSocket 和 SQLite Durable Object 中单独的 `body-tasks` 记录。
- 旧版业务数据和接口保留以兼容历史备份。新版客户端只读取任务图，旧版链接也进入同一工作区。

## 验证

`npm run test:all` 依次运行单测、lint、构建及四套浏览器回归。也可单独执行：

| 命令 | 覆盖 |
| --- | --- |
| `npm test` | 存储、版本冲突、HTTP、模型加载、缓存与旧数据兼容 |
| `npm run test:ui` | 触屏拾取、长按逐层隐藏与还原、任务编辑、横竖屏、深色和模型加载失败 |
| `npm run test:workflow` | 病症映射、双端同步、网络中断和冲突回滚 |
| `npm run test:motion` | 12 组关节动作、3 组全身联动、触摸拖动、运动中拾取、视角恢复、播放和加入任务 |
| `npm run test:cloudflare` | 本地 workerd、访问控制、WebSocket、SQLite 重启与备份 |

浏览器测试使用临时数据和独立端口，需要 Playwright 的 Chromium 或通过 `CHROME_PATH` 指定浏览器。

## 模型

人体网格来自 [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html)，© Database Center for Life Science，[CC BY 4.0](client/public/body/LICENSE.bodyparts3d.txt)。模型经过分组、量化和 Meshopt 压缩，15 个 GLB 合计约 7 MB。`npm run optimize:body` 会从 `assets/body-source/` 生成浏览器资源和缓存版本。`npm run icons` 生成应用图标。

全身播放、转场和拖动时使用轻量网格，停下时恢复原始细节。`npm run optimize:body` 同时生成运动索引；如果只调整了网格分组，可用 `node scripts/build-motion-lod.mjs` 单独更新 `motion-lod.bin`。索引加载失败时使用完整模型。

Three.js 按原始网格等比缩放，正交相机按视口调整取景。`client/src/screens/body/` 下的 `movements.js` 和 `chains.js` 定义单关节与全身肌群关系；`kinematics.js` 计算肢段变换和屏幕拖动轨迹；`stretch-rig.js` 在顶点着色器中完成关节过渡、肌腹形变和运动中拾取。动画展示典型动作趋势，不是个体的肌电、受力或长度测量。病症与部位的关联表在 `shared/body-tasks.js`。
