# 人体任务图

点三维人体上的肌肉，就地选择任务、删除已有任务，或直接看这块肌肉如何拉长和缩短。点清单里的名称，模型会转向对应部位。打开即可使用。

[打开在线演示](https://physio.pawpawmaster.com/) · [使用说明](docs/人体任务图使用说明.md) · [Cloudflare 部署](docs/Cloudflare部署.md)

![模拟数据：肌肉快捷菜单、屈膝时的联动、屈肘时的联动](docs/body-map-mobile.png)

## 三种用法

- **人体与任务**：42 个部位，共 82 个左右侧或中线位置。点肌肉或序号，选标记、按摩、松解、牵伸、训练即保存。可按名称和拼音首字母添加，编辑时长和顺序，勾选完成，删除或撤销。
- **常见病症**：选择 8 个主题中的一个，查看相关部位和解剖联系。点模型字母可在同一位置选任务或看肌肉演示。浏览和演示不会自动添加任务。
- **肌肉演示**：36 块肌肉或肌群、12 组双向动作。橙色表示拉长，绿色表示缩短。点联动肌名切换主角，或关闭联动单独观察。支持全身与局部、左右侧、旋转、播放、暂停和拖动进度。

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
| `npm run test:ui` | 触屏拾取、任务编辑、横竖屏、深色和模型加载失败 |
| `npm run test:workflow` | 病症映射、双端同步、网络中断和冲突回滚 |
| `npm run test:motion` | 12 组动作的双向起止帧、运动中拾取、联动、视角恢复、播放和加入任务 |
| `npm run test:cloudflare` | 本地 workerd、访问控制、WebSocket、SQLite 重启与备份 |

浏览器测试使用临时数据和独立端口，需要 Playwright 的 Chromium 或通过 `CHROME_PATH` 指定浏览器。

## 模型

人体网格来自 [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html)，© Database Center for Life Science，[CC BY 4.0](client/public/body/LICENSE.bodyparts3d.txt)。模型经过分组、量化和 Meshopt 压缩，15 个 GLB 合计约 7 MB。`npm run optimize:body` 会从 `assets/body-source/` 生成浏览器资源和缓存版本。`npm run icons` 生成应用图标。

Three.js 按原始网格等比缩放，正交相机按视口调整取景。`client/src/screens/body/movements.js` 按动作定义联动关系，`stretch-rig.js` 在顶点着色器中旋转肢段、渐变过渡并示意肌腹形变。演示中按相同的变换进行单像素拾取。动画用于观察相对变化，不提供肌纤维长度或关节角度测量。病症与部位的关联表在 `shared/body-tasks.js`。
