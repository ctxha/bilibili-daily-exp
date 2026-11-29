# B站每日经验自动获取工具 (`bilibili-daily-exp`)

一个零依赖的哔哩哔哩（Bilibili）每日经验自动获取工具集，拆分为两个独立方案，按需任选其一即可：

| 目录 | 适用场景 | 核心特点 |
| :--- | :--- | :--- |
| [`browser-extension/`](./browser-extension/README.md) | 平时会开电脑浏览器（Chrome / Edge） | Manifest V3 扩展，直接复用浏览器当前登录态，一键查看进度并完成任务，无需手动抄写 Cookie |
| [`server-systemd/`](./server-systemd/README.md) | 24 小时免开电脑自动挂机（Linux 服务器） | 纯 Python 3 标准库 + `systemd` service/timer，平时 **0 MB** 内存占用，`0600` 凭据隔离 |

## 每日经验获取说明

B 站每日升级经验上限为 **65 EXP/天**：

- **每日登录**（+5 EXP）：主动触发登录活跃接口，并交叉核验 `exp/reward` 与 `exp/log`。
- **观看视频**（+5 EXP）：上报视频播放心跳，异常时自动回退至观看历史接口。
- **每日投币**（+10 EXP/币，最高 +50 EXP）：自动跳过本人投稿、限制转载稿件最多投 1 枚、支持保留硬币底线与自定义优先 BV 号。
- **分享视频**（+5 EXP）：提交完整 Web 分享参数并核验是否真实入账。

> **关于分享经验的说明**：受 B 站近年 Web 端风控策略影响，部分账号通过网页接口（`share/add`）返回 `code=0` 时可能不会实际发放 +5 分享经验（通常需手机 App 端触发）。因此日常可稳定自动获取 **60 EXP/天**（登录 + 观看 + 投币），脚本会如实核验并报告实际到账情况。

## 安全提醒

- 切勿将包含个人 `SESSDATA`、`bili_jct` 或 `BILI_COOKIE` 的 `config.env` 文件提交到任何代码仓库（根目录 `.gitignore` 已默认排除 `config.env` 与运行状态文件）。
- 本项目仅限个人学习与辅助自用账号日常升级，请合理设置频率并遵守平台规则。

## License

[MIT](./LICENSE)
