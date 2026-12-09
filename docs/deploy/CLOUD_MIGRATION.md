# 把 SIM外贸获客系统从 Windows 电脑搬到云服务器

适用：系统现在跑在 Simon 的 Windows 电脑上（Docker Desktop，`scripts\local-setup.ps1` 安装）。搬到云服务器后，商家 24 小时可登录，电脑可以关机。

全部数据都会搬过去：商家账号、客户企业、邮件往来、CRM、报价单、付款记录、二步验证、商家邮箱密码、接口密钥、企业微信通知设置、导入导出文件。

## 0. 先读这三条

1. **`MERCHANT_SECRET_KEY` 必须原样带过去。** 商家邮箱密码、系统邮箱密码、二步验证密钥、企业微信 Webhook、接口密钥都是用它加密后存在数据库里的。换了或丢了它，这些资料全部无法读取，商家要重新填邮箱密码、管理员要重新绑定手机验证器。导出脚本会把整套 `.env*` 文件带走，导入和检查脚本会核对密钥是否一致。另外把它抄一份存进密码管理器。
2. **`SESSION_SECRET` 也原样带过去**，商家就不用重新登录。`INTERNAL_API_TOKEN`、数据库密码等其他设置也一起带走，不用重填。
3. **电脑上的系统在验证通过前不删除、不重装。** 云服务器有问题时，回到电脑上启动即可（第 7 节）。

## 1. 准备服务器和域名

| 项目 | 建议 |
|---|---|
| 配置 | 2 核 CPU / 4 GB 内存 / 60 GB SSD（系统盘），按月付费即可 |
| 系统 | Ubuntu 24.04 LTS（22.04 也可以） |
| 地区 | **香港或新加坡**。系统要访问海外网站（搜索、企业官网、Hunter、Exa、Stripe）并连接商家的海外邮箱，这两个地区线路好；而且**不需要 ICP 备案**。中国大陆服务器访问海外网站不稳定，网站对外开放还必须先备案，不建议 |
| 服务商 | 阿里云国际 / 腾讯云轻量（香港、新加坡）、AWS Lightsail、DigitalOcean、Vultr 等都可以 |
| 端口 | 只需要放行 22（SSH）、80、443。**不需要 25 端口**：系统通过商家邮箱服务商的 SMTP 465/587 发信、IMAP 993 收信，都是从服务器往外连 |
| 域名 | 一个自己的域名，例如 `app.你的域名.com`。在域名服务商（或 Cloudflare）添加 **A 记录**：`app` → 服务器公网 IP。域名在 Cloudflare 时，用本机证书方式（第 3 节方式 A）请把这条记录设为"仅 DNS"（灰色云朵） |

内存说明：数据库、工作台、3 个后台任务、本地搜索约用 1 GB；写信框翻译（LibreTranslate）约 1～1.5 GB。4 GB 加上脚本自动建的 2 GB 交换空间足够。第一次启动翻译服务时会下载语言模型，需要几分钟。

**DNS 尽早设置**（买好服务器就设），生效需要几分钟到几小时，证书要等域名指向服务器后才能申请。

## 2. 步骤总览和时间

| 步骤 | 在哪里做 | 用时 | 商家能否使用 |
|---|---|---|---|
| ① 买服务器、设 DNS | 服务商控制台 | 20 分钟 | 正常使用（电脑） |
| ② 服务器初始化 `server-bootstrap.sh` | 服务器 | 10 分钟 | 正常使用 |
| ③ 演练：电脑导出（`-Restart`）→ 服务器导入 → 检查 | 电脑 + 服务器 | 40 分钟（首次构建程序镜像 10 分钟） | 正常使用（导出时停几分钟） |
| ④ 正式切换：电脑导出 → 传输 → 服务器导入 | 电脑 + 服务器 | 20～40 分钟 | **停机窗口** |
| ⑤ 上线检查（第 6 节） | 浏览器 | 20 分钟 | 已在云服务器上使用 |

停机窗口从第 ④ 步电脑导出开始，到服务器检查通过、商家能打开新地址结束，一般 **30～45 分钟**。建议选在晚上或周末，提前告诉商家（第 8 节）。

## 3. 服务器初始化（第 ② 步）

用 SSH 登录服务器（Windows 自带：PowerShell 里 `ssh root@服务器IP`），然后：

```bash
curl -fsSLO https://raw.githubusercontent.com/minner-965/International-AI-Powered-Overseas-Lead-Generation-System-Proposal/claude/gifted-hypatia-59rtaf/scripts/cloud/server-bootstrap.sh
bash server-bootstrap.sh --branch claude/gifted-hypatia-59rtaf
```

仓库是私有的时候，上面的 `curl` 下载不到：先在 GitHub 建一个只读令牌（Settings → Developer settings → Fine-grained tokens，只勾本仓库的 Contents: Read），然后把电脑上仓库里的 `scripts\cloud\server-bootstrap.sh` 用 scp 传上去再运行：

```powershell
scp scripts\cloud\server-bootstrap.sh root@服务器IP:/root/
```

脚本问令牌时粘贴进去（不显示、不保存）。脚本做的事：系统更新、安装 Docker（官方源）、防火墙只开 22/80/443、建 2 GB 交换空间、开启自动安全更新、建目录 `/opt/sim/app`（程序）、`/opt/sim/backups`（备份）、`/opt/sim/bundles`（导出包）、下载程序、设置每晚备份。可以重复运行。

**云服务商控制台的"安全组 / 防火墙"也要放行 TCP 22、80、443**（很多服务商默认只开 22）。

HTTPS 两种方式，导入时选择：
- **方式 A：本机自动证书（推荐）**。Caddy 在服务器上自动申请并续期 Let's Encrypt 证书，需要域名 A 记录指向服务器、80/443 已放行。
- **方式 B：Cloudflare Tunnel**。不开放 80/443 也能访问，适合已经在用隧道的情况：在服务器上按 `CLOUDFLARE_TUNNEL.md` 第 2B 节重新建隧道（Linux 版 cloudflared，服务指向 `http://127.0.0.1:3100`），再把域名指向新隧道。

两种方式都会自动设置 `TRUST_PROXY=1`、`ALLOWED_ORIGINS=你的域名`、`PUBLIC_BASE_URL=https://你的域名`，登录 Cookie 走 HTTPS 安全模式。工作台的 3100 端口只在服务器内部开放，外网只能经过 HTTPS 访问。

## 4. 演练（第 ③ 步，强烈建议）

演练不影响电脑上的正常使用，目的是提前构建程序、发现问题。

**电脑上**（PowerShell，仓库目录，例如 `E:\claude\SIM`）：

```powershell
git pull
powershell -ExecutionPolicy Bypass -File scripts\cloud\export-from-windows.ps1 -Restart
```

`git pull` 只是为了拿到导出脚本，不需要重新运行 `local-setup.ps1`。脚本会：停止工作台和后台任务（数据库保持运行）→ 导出数据库 → 统计各表行数和迁移记录 → 复制全部 `.env*` 和数据文件 → 写清单和校验值 → 打包。`-Restart` 表示导出后马上恢复电脑上的系统（演练用），整个过程停几分钟。

装了 7-Zip（https://www.7-zip.org/）时会请你设置压缩包密码（输入两次），生成加密的 `.7z`；没装时生成 `.zip` 并提示未加密。导出包在仓库的上一级目录，例如 `E:\claude\sim-migration-20261210-2130.7z`。

传到服务器（**只用 scp，不要用邮件、微信、QQ、网盘**，包里有全部密钥）：

```powershell
scp E:\claude\sim-migration-20261210-2130.7z root@服务器IP:/opt/sim/bundles/
```

**服务器上**：

```bash
cd /opt/sim/app
bash scripts/cloud/import-on-server.sh /opt/sim/bundles/sim-migration-20261210-2130.7z --domain app.你的域名.com --https caddy
```

（用隧道时 `--https tunnel`。）导入脚本：核对每个文件的校验值 → 放好 `.env*`（权限 600），**`MERCHANT_SECRET_KEY` 为空或和导出时不一致就停止** → 写入域名设置 → 构建程序（首次约 10 分钟）→ 只启动数据库 → 恢复到空数据库（库里已有数据会拒绝，除非加 `--force`，且会先备份）→ 核对每张表行数和迁移记录完全一致 → 恢复数据文件 → 执行新的数据库迁移 → 启动全部服务 → 运行检查。

检查结果是一张表，全部 PASS 即可：

```
结果    检查项 / check                      说明 / detail
PASS    工作台 / web                        http://127.0.0.1:3100/api/health
PASS    HTTPS 访问 / public address         https://app.你的域名.com
PASS    本地搜索 / SearXNG                  healthz OK
PASS    后台任务 / category-worker          healthy
PASS    后台任务 / outreach-worker          healthy
PASS    后台任务 / data-worker              healthy
PASS    数据库 / database                   lead_generation (17.x)
PASS    迁移记录 / migration ledger         最新 0xx_...（导出时 0xx_...）
PASS    数据行数 / row counts               13 张表与导出包一致或更多
PASS    加密资料可解密 / secrets decrypt    检查 n 条，解密成功 n 条，失败 0 条
```

"HTTPS 访问"是 WARN 时一般是 DNS 还没生效或证书还在申请，过几分钟再运行 `bash scripts/cloud/verify.sh`。

**演练时服务器上的系统不要给商家用。** 演练结束后可以先 `docker compose stop` 停掉服务器上的系统，等正式切换。

## 5. 正式切换（第 ④ 步）

1. 提前通知商家停机时间（第 8 节）。
2. 电脑上导出，**不加 `-Restart`**（导出后电脑上的系统保持停止，确保之后不会再有新数据写进电脑）：
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\cloud\export-from-windows.ps1
   scp E:\claude\sim-migration-<时间>.7z root@服务器IP:/opt/sim/bundles/
   ```
3. 服务器上导入。演练时已经导入过一次，所以要加 `--force`（覆盖演练数据，会先备份）；程序已构建过，加 `--skip-build` 节省时间：
   ```bash
   cd /opt/sim/app
   bash scripts/cloud/import-on-server.sh /opt/sim/bundles/sim-migration-<时间>.7z --domain app.你的域名.com --https caddy --force --skip-build
   ```
   演练之后又 `git pull` 过新代码时，去掉 `--skip-build`。
4. 检查表全部 PASS 后，用浏览器打开 `https://app.你的域名.com`，管理员账号登录（密码和手机验证码都不变）。
5. 用隧道且域名不变时：停掉电脑上的 cloudflared 服务（`cloudflared service uninstall`），确认域名已指向服务器上的新隧道。
6. 按第 6 节逐项检查，然后通知商家恢复使用。
7. 检查都通过后删除导出包：服务器 `rm -rf /opt/sim/bundles/*`，电脑上删除 `sim-migration-*` 文件。

## 6. 上线检查清单

- [ ] 管理员登录成功，二步验证 6 位码可用
- [ ] 商家管理里商家数量、状态、试用到期日和电脑上一致
- [ ] 随便打开几家企业：详情、跟进记录、报价单都在
- [ ] **收信**：设置 → 发信健康 / 回复页，等 10 分钟看到新回复同步进来（收信进度保存在数据库里，会从断点继续）
- [ ] **发信**：给自己的邮箱发一封测试邮件（商家邮箱页"发测试邮件"），确认收到。发信走商家自己邮箱服务商的 SMTP，服务器 IP 变化不影响 SPF
- [ ] **系统邮件**：设置 → 系统邮件 → 发送测试邮件
- [ ] **企业微信**：设置 → 企业微信群通知 → 发送测试消息，群里收到
- [ ] **在线支付**：Stripe 后台把 Webhook 地址改成 `https://app.你的域名.com/api/webhooks/payments/stripe`（签名密钥不变时 `.env` 不用改）；支付宝的回调地址由 `PUBLIC_BASE_URL` 自动生成，已在导入时设好。用最小金额或测试模式付一笔，确认付款记录出现
- [ ] **客户搜索**：选 1 个市场 + 1 个类目建一次小的研究任务，确认能找到企业
- [ ] **飞书**（如在用）：记一条电话跟进，飞书表出现一行
- [ ] 导出 Excel 能下载
- [ ] 第二天早上看 `/var/log/sim-backup.log`，有"备份完成"

## 7. 回滚（回到电脑上）

切换后发现严重问题、且商家还没有在服务器上产生新数据时：

1. 服务器上 `cd /opt/sim/app && docker compose stop`
2. 电脑上启动原来的系统：
   ```powershell
   docker compose up -d postgres searxng translate demo-dashboard category-worker outreach-worker data-worker
   ```
3. 域名改回电脑：用隧道时在电脑上重新 `cloudflared service install`；用 A 记录的话商家暂时用电脑的隧道地址。

商家已经在服务器上用了一段时间之后再回滚，服务器上的新数据需要搬回电脑，请联系开发处理（服务器上可用 `bash scripts/cloud/export-bundle.sh` 导出同格式的包）。

## 8. 通知商家

- 用自己的域名或固定隧道地址时：**登录地址不变**，只需告诉商家停机时间，例如："系统将于 12 月 12 日 21:00–22:00 升级维护，期间暂停使用，之后用原地址登录，账号密码不变。"
- 之前用临时地址（`xxx.trycloudflare.com`）时：把新地址 `https://app.你的域名.com` 发给商家，账号密码不变。
- 停机期间发出的邮件不会丢：回复留在商家邮箱里，恢复后自动同步进系统。

## 9. 日常运维（服务器上，`cd /opt/sim/app`）

```bash
docker compose ps                          # 各服务状态（已自动包含云端设置和 Caddy）
docker compose logs --tail 80 outreach-worker
bash scripts/cloud/verify.sh               # 随时检查
bash scripts/cloud/backup.sh               # 立即备份（每晚 03:17 自动备份，保留 14 天，在 /opt/sim/backups）
bash scripts/cloud/update.sh               # 更新：先备份 → 拉代码 → 构建 → 迁移 → 重启 → 检查
bash scripts/cloud/restore-backup.sh /opt/sim/backups/sim-lead_generation-20261215-0317.dump   # 恢复备份（输入 RESTORE 确认）
```

- 私有仓库更新：先运行 `bash scripts/cloud/server-bootstrap.sh`（输入令牌拉取代码），再 `bash scripts/cloud/update.sh --no-pull`。
- 备份不含 `.env`。服务器整机丢失时，需要备份文件 + 原来的 `MERCHANT_SECRET_KEY`、`SESSION_SECRET`（存在密码管理器里的那份）才能完整恢复。建议在 `scripts/cloud/backup.sh` 末尾按注释加一行异地复制（rclone 到对象存储，或 scp 到另一台机器）。
- `restore-backup.sh` 恢复前会把当前数据库另存为 `before-restore-*.dump`，这类文件不会自动删除，确认无用后手动删。
- 修改设置：编辑 `/opt/sim/app/.env`（工作台读取的大部分设置在 `.env.phase2`、邮件在 `.env.phase7-outreach`，与电脑上相同），然后 `docker compose up -d --force-recreate demo-dashboard category-worker outreach-worker data-worker`。**不要改 `MERCHANT_SECRET_KEY` 和 `SESSION_SECRET`。**

## 10. 不用 Docker 的服务器

只有不能装 Docker 的服务器（例如某些沙盒）才用 `scripts/linux/sim-server.sh`，见 `runbooks/LINUX_SERVER.md`。从电脑的导出包装到这种服务器：先 `SIM_FROM_ENV=<解开的导出包>/env bash scripts/linux/sim-server.sh install`（沿用全部密钥），`db-init` 之后 `bash scripts/linux/sim-server.sh restore <导出包>/db/<数据库名>.dump`。

## 11. 脚本一览（`scripts/cloud/`）

| 文件 | 在哪运行 | 作用 |
|---|---|---|
| `export-from-windows.ps1` | 电脑 | 导出迁移包（数据库、`.env*`、文件、清单与校验值），可用 7-Zip 加密 |
| `server-bootstrap.sh` | 服务器 | 初始化新服务器、下载程序、设置每晚备份 |
| `import-on-server.sh` | 服务器 | 校验并导入迁移包、设置域名和 HTTPS、启动、检查 |
| `verify.sh` | 服务器 | 检查工作台、搜索、后台任务、行数、迁移记录、密钥能否解密，输出 PASS/FAIL 表 |
| `backup.sh` / `restore-backup.sh` | 服务器 | 每晚备份（14 天轮换）/ 恢复备份 |
| `update.sh` | 服务器 | 更新程序 |
| `export-bundle.sh` | Linux | 从 Linux（Docker 或无 Docker）导出同格式迁移包，用于服务器之间搬迁 |
| `check-secrets.mjs` | 由 verify.sh 调用 | 只读检查加密资料能否用当前密钥解密 |

相关文件：根目录 `compose.cloud.yaml`（云端设置：工作台端口只对本机开放、Caddy、n8n 默认不启动）、`Caddyfile`（HTTPS 入口）。

## 12. 已验证 / 未验证（2026-12-09）

- 已在开发环境实测：用全部迁移文件建库并写入商家、管理员（二步验证密钥）、商家邮箱密码、接口密钥、系统邮箱密码、企业微信 Webhook（都用测试密钥加密）→ 导出 → 导入到新库 → 203 张表行数完全一致、迁移记录一致、5 类加密资料全部能解密；故意换错密钥、篡改导出包、密钥为空、库里已有数据时都会正确停止；备份、14 天轮换、恢复备份也实测通过。`export-from-windows.ps1` 用 PowerShell 7 在 Linux 上配合模拟的 docker 命令完整跑通，生成的 .zip 能被导入脚本正确导入。
- 未验证：真实 Docker 环境（开发环境没有 Docker）下的构建、Caddy 申请证书、`docker compose` 各命令；Windows PowerShell 5.1 实际运行；7-Zip 加密打包；真实云服务器。这些在第一次演练（第 4 节）时验证。
