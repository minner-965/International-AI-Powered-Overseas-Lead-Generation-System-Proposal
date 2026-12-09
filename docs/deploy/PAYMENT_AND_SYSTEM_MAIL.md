# 开通在线支付和系统邮箱

写于 2026-12-09（迁移 084）。在线支付需要一个固定的 https 地址（自己的域名，或迁到云服务器后的地址），先把地址定下来再开通。

## 0. 设置写在哪个文件

- Docker（电脑上或云服务器）：写在 `.env.phase7-api`，网页程序读取这个文件。`.env` 里的同名设置**不会**生效。
- 已经装过的电脑：`local-setup.ps1` 不会给已存在的 `.env.phase7-api` 补新设置，请从 `.env.phase7-api.example` 末尾"System mailbox / Online payment"一段复制到 `.env.phase7-api`，再填值。
- 没有 Docker 的 Linux 服务器（`scripts/linux/sim-server.sh`）：写在 `/opt/sim/.env`。
- 改完后重启：Docker 用 `docker compose up -d demo-dashboard`；Linux 用 `bash scripts/linux/sim-server.sh restart`。
- 密钥只写在服务器自己的文件里，**不要提交到 git、不要发到聊天里**。

所有开通方式都要先填：

```
PUBLIC_BASE_URL=https://你的域名        # 不带结尾的 /
PAYMENT_PROVIDERS=stripe,alipay          # 只开一个就只写一个
```

## 1. 套餐

管理员登录 → 系统设置 → "在线支付套餐"：新建套餐（名称、月数、价格、币种、可用的支付方式），可停用，不能删除用过的套餐。支付宝只能收人民币（CNY），Stripe 按你的 Stripe 账户支持的币种。

商家在"我的 → 续费与付款"选套餐付款；付款成功后自动标为付费并按月数延长到期日（从原到期日或今天中较晚的一天算起）。停用的商家在线付款后不会自动恢复，由你决定。

## 2. Stripe

1. Stripe 后台 → Developers → API keys：复制密钥填 `STRIPE_SECRET_KEY`（测试用 `sk_test_…`，正式用 `sk_live_…`）。也可以建一个只有 Checkout Sessions 写权限的受限密钥。
2. Developers → Webhooks → Add endpoint：
   - 地址：`https://你的域名/api/webhooks/payments/stripe`
   - 事件只选这 4 个：`checkout.session.completed`、`checkout.session.async_payment_succeeded`、`checkout.session.async_payment_failed`、`checkout.session.expired`
3. 打开这个回调的 Signing secret（`whsec_…`），填 `STRIPE_WEBHOOK_SECRET`。测试模式和正式模式的密钥不同，换模式要两样一起换。
4. 可选：在 Stripe 的支付方式设置里开通支付宝、微信支付，并填 `STRIPE_PAYMENT_METHOD_TYPES=card,alipay,wechat_pay`；不填就按 Stripe 后台的设置。
5. 先用测试密钥付一笔（测试卡 4242 4242 4242 4242），确认商家到期日延长、收到收款邮件，再换正式密钥。

## 3. 支付宝

1. 支付宝开放平台（open.alipay.com）创建网页 / 移动应用，添加"电脑网站支付"和"手机网站支付"两个产品，审核通过后把 AppID 填 `ALIPAY_APP_ID`。
2. 用支付宝密钥工具生成 RSA2（2048）密钥对。在应用的"接口加签方式"选**公钥**模式（不是证书模式），上传应用公钥。
3. 应用私钥填 `ALIPAY_PRIVATE_KEY`；上传后页面显示的"支付宝公钥"填 `ALIPAY_PUBLIC_KEY`。整段粘贴即可（带或不带 BEGIN/END 行都行）。
4. 回调地址 `https://你的域名/api/webhooks/payments/alipay` 每次付款都会自动带上，不用另外设置。
5. 先用沙箱：`ALIPAY_GATEWAY=https://openapi-sandbox.dl.alipaydev.com/gateway.do`，配沙箱应用的 AppID 和密钥，用沙箱买家账号付一笔；正式上线时把 `ALIPAY_GATEWAY` 清空，换成正式应用的值。

## 4. 付款怎样才算成功

只有支付平台发来的回调同时满足下面全部条件，才记为付款：签名验证通过；状态为已付款；金额、币种、订单号和系统里的记录一致；是同一个支付宝应用 / 同一种 Stripe 模式。同一笔回调重复发来只记一次。付款后跳回的页面只查看状态，不会记账。

金额不符或订单状态不对的回调只记录、不入账，在"在线支付套餐"卡片的"最近回调"里能看到，需要你人工核对后在商家管理里手动记录付款。

## 5. 系统邮箱

管理员登录 → 系统设置 → "系统邮箱"：选邮箱类型（腾讯企业邮、阿里企业邮、163、Gmail、Outlook 等会自动填服务器和端口），填账号、密码（企业邮箱一般用"客户端专用密码"或授权码），发件人名称和地址，保存后点"发送测试邮件"。

会自动发的邮件（可逐项关闭）：收到试用申请、申请通过（含登录地址和临时密码，首次登录须改密码）、申请被拒绝（原因默认不发，审核时勾选才附上）、在线收款成功。申请通过的邮件里的链接用 `PUBLIC_BASE_URL`；没填时邮件请对方联系 SIM。

建议用专门的地址（例如 noreply@你的域名 或 service@你的域名），不要用开发信邮箱，避免互相影响送达率。
