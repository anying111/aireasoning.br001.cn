# 炉石民间赛事平台

## 项目简介

本项目是一个面向《炉石传说》民间赛事的开源工具箱，把一场比赛从报名审核、选手卡、对阵编排、比分上报，到八强公示、赏金结算、抽奖互动和赛后资料沉淀串成一套可直接部署的网站；同时提供名人堂、卡牌评分、世界赛数据等社区内容模块。

项目不依赖数据库或前端框架：后端是原生 PHP 8.x，业务数据以 JSON 文件保存在 `data/`，适合民间赛事组织者、个人站长和小规模开发团队使用，也适合作为开源练手与共创项目。公开仓库已做脱敏，仅保留空数据结构和示例赛事，真实数据与密钥都留在本地，不进入 Git。

- **后端**：原生 PHP 8.x，无需数据库
- **存储**：JSON 文件（`data/`），便于直接查看与版本管理
- **前端**：原生 HTML / CSS / JavaScript，无构建步骤
- **许可**：[MIT](LICENSE)

> 本项目已做公开化脱敏：`data/` 中只保留空数据结构和一个示例赛事，真实用户数据、赛事结果、密钥与备份已移入本地 Git 忽略目录 `_private/`，不会进入公开仓库。

---

## 功能一览

| 模块 | 说明 | 主要入口 |
| --- | --- | --- |
| 赛事中心 | 赛事列表、报名、公告、赛程与结果 | `tournaments.html`、`tournament.html` |
| 赛事后台 | 选手审核、对阵生成、比分确认、奖金结算 | `tournament-admin.html` |
| 战队 | 战队登记与成员选手卡 | `teams.html`、`team.html` |
| 名人堂 | 大神/公众号收录、申请与管理端审核 | `hall.html` |
| 卡牌工具 | 卡牌评分、费用对比 | `cards.html`、`cost-compare.html` |
| 赏金与抽奖 | 奖池展示、赏金榜、提现登记、抽奖 | `bounty.html`、`api/tournament.php` |
| 世界赛 | 世界冠军赛对阵与战况展示 | `world.html` |
| 账号 | 注册登录、个人中心、账号合并、微信/小程序绑定 | `profile.html`、`merge.html`、`wx_bind.html` |
| 贡献者 | 网站内贡献者名单与头像展示 | `contributors.html` |

---

## 快速开始

### 本地运行

需要 PHP 8.x，并启用 `json` 扩展。

```bash
php -S 127.0.0.1:8000
```

浏览器打开 <http://127.0.0.1:8000/>。

> `php -S` 仅用于本地开发预览，请勿直接暴露到公网。正式环境建议使用 Nginx / Apache + PHP-FPM。

### 部署到共享主机

1. 把项目文件上传到站点根目录（`index.html` 所在目录）。
2. 确认 PHP 对以下路径有写权限：`data/`、`data/events/`、`data/tournament/`。
3. 如需微信/小程序登录，配置环境变量或恢复本地配置文件（见下文）。
4. 打开首页确认能读取示例赛事。

---

## 目录结构

```text
.
├── api/                       # 后端接口
│   ├── tournament.php         # 赛事主接口（报名、赛程、比分、后台等）
│   ├── team.php               # 战队与选手卡
│   ├── hall.php               # 名人堂
│   ├── cards.php              # 卡牌数据
│   ├── vote.php / visit.php   # 投票与访问统计
│   ├── wx_*.php / mp_*.php    # 微信网页授权与小程序接入
│   └── *_engine.php           # 赛制引擎
├── css/ js/                   # 样式与前端逻辑
├── images/ img/ music/        # 站点素材
├── data/                      # 公开示例数据（无真实用户信息）
│   ├── users.json             # 用户结构：{"seq":0,"users":[]}
│   ├── events.json            # 赛事列表
│   ├── hall.json              # 名人堂
│   ├── contributors.json      # 网站贡献者名单
│   ├── tournament/            # 默认赛事数据结构
│   └── events/example-cup/    # 示例赛事，复制后可创建新赛事
├── _private/                  # 本地真实数据、密钥、备份（Git 已忽略）
├── contributors.html          # 贡献者页面
├── CONTRIBUTING.md            # 贡献指南
├── INVITE.md                  # 共创邀请文案
└── LICENSE                    # MIT 许可
```

---

## 数据说明

所有业务数据都是 JSON 文件，无需数据库。

- **用户**：`data/users.json`
- **赛事列表**：`data/events.json`
- **单场赛事**：`data/events/{slug}/`
  - `event.json`：赛事配置（名称、赛制、报名开关、规则等）
  - `players.json`：报名选手
  - `matches.json`：对阵与比分
  - `decklists.json`：交牌表
  - `team.json` / `sponsor.json`：战队与赞助配置
- **名人堂**：`data/hall.json`
- **贡献者**：`data/contributors.json`

新增赛事最简单的方式：复制 `data/events/example-cup/` 为新的 slug 目录，修改 `event.json`，再在 `data/events.json` 的 `list` 中追加一条记录。

---

## 恢复本地真实数据

公开仓库把真实数据留在 `_private/`，不会进入 Git。若要在本地继续用原数据运行：

```bash
mv data _private/data-sanitized
mv _private/data data
mv _private/config/mp_config.php api/mp_config.php
mv _private/config/wx_config.php api/wx_config.php
```

反向恢复（重新回到公开版）：

```bash
mv data _private/data
mv _private/data-sanitized data
mv api/mp_config.php _private/config/mp_config.php
mv api/wx_config.php _private/config/wx_config.php
```

> 恢复真实数据后，请确认 `git status` 中没有 `data/` 与 `api/*_config.php` 的改动被暂存。

---

## 微信与小程序配置

公开版 `api/mp_config.php`、`api/wx_config.php` 默认关闭微信/小程序登录，密钥从环境变量读取：

| 变量 | 说明 |
| --- | --- |
| `WX_ENABLE` / `MP_ENABLE` | 设为 `true` 开启对应登录 |
| `WX_APPID` / `WX_SECRET` | 公众号网页授权 AppID / AppSecret |
| `MP_APPID` / `MP_SECRET` | 小程序 AppID / AppSecret |
| `MP_JWT_SECRET` | JWT 签名密钥，至少 32 位随机串 |
| `MP_GATEWAY_KEY` | 可选网关密钥（Header `X-MP-Key`） |
| `WX_PROXY` / `MP_INTERNAL_BASE` | 可选授权中转页 / 内部回调基址 |

也可以直接从 `_private/config/` 恢复原始配置文件，但**永远不要提交它们**。

---

## 隐私与安全

- 公开仓库不包含真实用户名、OpenID、头像、联系方式、报名数据、比赛结果或管理员密码。
- `data/admin.key` 由管理员在本地自行创建，已被 `.gitignore` 忽略。
- 任何 PR 都不得包含真实用户数据与密钥；示例请使用占位值。
- 前端用户输入均已做 HTML 转义；后端新增接口请继续沿用这一约定。

---

## 参与共创

欢迎提 Issue、修 Bug、补文档、优化赛事流程或做前端改进。

- 贡献流程与规范：[CONTRIBUTING.md](CONTRIBUTING.md)
- 社群/论坛邀请文案：[INVITE.md](INVITE.md)
- 网站贡献者页：`contributors.html`，数据来自 `data/contributors.json`

合并 PR 后，在 `data/contributors.json` 追加你的条目即可出现在网站上；头像支持 GitHub 头像链接或站内图片路径，留空时显示昵称首字占位图。

---

## 常见问题

**Q：启动 PHP 内置服务器时提示 `json` 扩展缺失？**  
A：请在 `php.ini` 中启用 `extension=json`（PHP 8 通常默认内置），或使用集成环境。

**Q：页面能打开但赛事列表为空？**  
A：确认 `data/events.json` 的 `list` 中有 `example-cup`，且 `data/events/example-cup/event.json` 存在、PHP 有读取权限。

**Q：登录后写入失败？**  
A：检查 `data/` 及子目录的写权限；共享主机通常需要设置为 `755` 或 `775`。

**Q：可以直接把 `php -S` 当正式服务用吗？**  
A：不建议。内置服务器是单线程开发工具，正式环境请使用 Nginx / Apache + PHP-FPM。

---

## 许可

本项目代码采用 [MIT License](LICENSE)，可自由使用、复制、修改、合并、发布、分发、再许可和/或销售副本，但须保留版权声明与许可声明。

```text
Copyright (c) 2026 大神丨啤酒屋南曦
```

### 第三方素材

- `js/html2canvas.min.js`：html2canvas 1.4.1，MIT License，版权归 Niklas von Hertzen 所有。
- `images/`、`img/`、`music/` 中的图片、队标、海报与音频为社区/原权利人素材，重新分发前请自行确认授权。
- 项目中的赛事名称、战队名称与人物昵称仅作示例展示，不代表任何官方立场。

---

<sub>由社区共同维护 · 感谢每一位贡献者</sub>
