# B站每日经验自动化脚本（Linux / systemd 定时版）

纯 Python 3 标准库实现，**零第三方依赖**，通过 `systemd` 定时任务实现低功耗、最小权限自动收集每日经验：
- **程序目录**：`/opt/bilibili-daily-exp/`
- **数据与凭据目录**：`/var/lib/bilibili-daily-exp/`（`0700`，独立低权限系统用户 `bilibili-daily-exp`）
- **资源占用**：平时 **0 MB** 内存，每天跑完即退出（`MemoryMax=128M`，运行仅约数秒）
- **定时计划**：每天 `08:23 Asia/Shanghai`（随机偏移 0–10 分钟）自动执行

## 1. 获取 B 站登录凭证（推荐扫码，支持自动续期）

**方式一（推荐）：在服务器直接扫码生成独立长效会话（约 180 天有效期 + 自动续期）**

```bash
sudo -u bilibili-daily-exp /usr/bin/python3 /opt/bilibili-daily-exp/bili_exp.py --config /var/lib/bilibili-daily-exp/config.env --login
```

运行后会输出 `QR_URL=...`，用手机 B 站 App 扫码确认即可自动写入 `BILI_COOKIE` 与 `REFRESH_TOKEN`。独立会话不会因电脑浏览器退出或轮换而失效。

**方式二：手动从浏览器复制 Cookie**

1. 在浏览器登录 [bilibili.com](https://www.bilibili.com/)。
2. 按 `F12` 打开开发者工具 → **Application（应用程序）** → **Cookies** → `https://www.bilibili.com`。
3. 复制 `SESSDATA` 与 `bili_jct`（也可以在 Network 请求头中复制完整 `Cookie`）。

## 2. 服务器部署步骤（Ubuntu / Debian 等 systemd 环境）

```bash
# 1. 创建独立低权限系统用户与目录
sudo useradd --system --home-dir /var/lib/bilibili-daily-exp --shell /usr/sbin/nologin --no-create-home bilibili-daily-exp
sudo mkdir -p /opt/bilibili-daily-exp /var/lib/bilibili-daily-exp
sudo chown bilibili-daily-exp:bilibili-daily-exp /var/lib/bilibili-daily-exp
sudo chmod 700 /var/lib/bilibili-daily-exp

# 2. 复制程序与 systemd 单元（假设当前位于 server-systemd/ 目录）
sudo cp bili_exp.py config.env.example /opt/bilibili-daily-exp/
sudo chmod 755 /opt/bilibili-daily-exp/bili_exp.py
sudo cp systemd/bilibili-daily-exp.service systemd/bilibili-daily-exp.timer /etc/systemd/system/

# 3. 初始化凭据文件并锁紧权限
sudo cp /opt/bilibili-daily-exp/config.env.example /var/lib/bilibili-daily-exp/config.env
sudo chown bilibili-daily-exp:bilibili-daily-exp /var/lib/bilibili-daily-exp/config.env
sudo chmod 600 /var/lib/bilibili-daily-exp/config.env
sudo nano /var/lib/bilibili-daily-exp/config.env   # 填入 SESSDATA/BILI_JCT 或 BILI_COOKIE

# 4. 重载并启用定时任务
sudo systemctl daemon-reload
sudo systemctl enable --now bilibili-daily-exp.timer
```

## 3. 常用运维与测试命令

查询当前账号与今日经验进度（只读，不发写请求）：

```bash
sudo -u bilibili-daily-exp /usr/bin/python3 /opt/bilibili-daily-exp/bili_exp.py --config /var/lib/bilibili-daily-exp/config.env --state-dir /var/lib/bilibili-daily-exp --status
```

手动立即触发一次完整任务：

```bash
sudo systemctl start bilibili-daily-exp.service
```

查看运行日志与最近一次执行结果：

```bash
journalctl -u bilibili-daily-exp.service -n 50 --no-pager
sudo cat /var/lib/bilibili-daily-exp/last-run.json
systemctl list-timers bilibili-daily-exp.timer --no-pager
```

## 注意事项

- **Cookie 失效退出码**：配置缺失或 Cookie 失效时脚本返回退出码 `78`，已配置 `RestartPreventExitStatus=77 78` 防止无效重试；如在 `config.env` 中填写 `NOTIFY_WEBHOOK_URL`（飞书/钉钉/企业微信/Server酱/Bark），失效时会自动推送提醒。
- **关于分享 +5 经验**：受 B 站 Web 端风控限制，服务器脚本可稳定完成 **登录 (+5) + 观看 (+5) + 投币 (+50) = 60 经验/天**；分享任务会尝试提交并如实核验是否到账。
- **网络直连**：脚本已显式禁用代理环境继承（`ProxyHandler({})`），直接访问 B 站接口。
