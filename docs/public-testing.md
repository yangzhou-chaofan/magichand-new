# 公网测试与密码管理

Magic Hand 默认是一个本地工具：

- HTTP 服务**永远只 bind `127.0.0.1`**，不会绑定 `0.0.0.0`；
- 公网访问必须通过本机 nginx 反向代理，或 Cloudflare Tunnel、ngrok、Tailscale 等隧道转发到这个 localhost 端口；
- 没有设置访问密码时，非 loopback Host 的请求全部返回 403，避免把本机 DSH 误暴露到公网；
- 真实 DSH 可以运行 bash、读写工作区、调用模型，**不要把未加密码保护的实例公开**。

当前版本使用**单管理员密码**，不是多用户账号体系。所有拿到密码的人共享同一个森林、DSH session 和工作区。

---

## 1. 初始化密码（只需一次，在 localhost 完成）

```sh
cd magichand-new
npm run build
MAGICHAND_MODE=demo npm start
```

打开 `http://127.0.0.1:4318`，点击右上角 `Runtime` → `Password & access`，或者直接访问：

```text
http://127.0.0.1:4318/__gate
```

第一次会看到 “Set an access password.” 页面（密码至少 12 位）。设置完成后：

- 浏览器默认勾选“Remember this device for 90 days”，拿到 90 天 HttpOnly / SameSite=Lax 持久化 cookie（服务重启仍有效，哈希保存在 `.magichand/auth-sessions.json`）；取消勾选则是 12 小时临时 cookie；
- 密码以带随机盐的 scrypt 哈希写入 `.magichand/auth.json`，不会保存明文；
- 从此以后，本地和公网浏览器都需要在 `/__gate` 登录；
- 本地运行期间仍可以再用 `Runtime → Password & access` 进入管理页。

> 没设置密码时，localhost 可以直接打开 app，但公网 Host 会被拒绝。所以顺序是：先在 localhost 设置密码，再开放公网入口。

## 2. 测试模式

### 只测 UI（推荐第一步）

```sh
MAGICHAND_MODE=demo npm start
```

不启动 DSH、不调用模型。密码保护仍然生效，测试者只能看到演示数据并操作程序化任务。

### 真实 DSH 公网联调

```sh
MAGICHAND_MODE=live \
MAGICHAND_WORKDIR=/srv/magichand-public/workspace \
MAGICHAND_DSH_HOME=/srv/magichand-public/dsh-home \
npm start
```

- `MAGICHAND_WORKDIR` 指向独立测试目录，不要指向个人主目录或主项目；
- `MAGICHAND_DSH_HOME` 指向独立 DSH home，避免把主 `~/.dsh` 的会话和凭据直接暴露；
- 真实 DSH 的 tool policy / sandbox / approval 仍然生效，本仓库不绕过它们；
- 测试结束清理测试工作区、隔离 DSH home 与 `.magichand/state.live.json`。

## 3. 开放公网入口

### 本机 nginx（域名已指向本机）

如果 DNS 已经指向本机，且 nginx 终止 TLS，可以不用隧道。在对应的 HTTPS vhost 中把上游改到 `127.0.0.1:4318`；再为 SSE 单独加一个 location，避免 nginx 缓冲事件流：

```nginx
location = /api/events {
  proxy_pass http://127.0.0.1:4318;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Real-IP $remote_addr;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_buffering off;
  proxy_cache off;
  proxy_read_timeout 1h;
  proxy_send_timeout 1h;
}
```

主 `location /` 同理指向 `127.0.0.1:4318`。改完以 root 运行 `nginx -t` 和 `nginx -s reload`。不要因此把应用绑定到 `0.0.0.0`；应用仍只监听 loopback，由 nginx 负责公网侧。

### 隧道（临时入口）

项目不会自动启动任何公网隧道。需要先安装 `cloudflared`、`ngrok` 或 `tailscale`。网络工具未安装时，`npm start` + 密码设置依然可以在本地正常工作。

#### Cloudflare Tunnel（临时随机地址）

```sh
cloudflared tunnel --url http://127.0.0.1:4318
```

终端会打印一个 `https://<random>.trycloudflare.com`。打开它：

1. 未登录时看到 “Sign in to this workspace.”；
2. 输入 localhost 上设置的管理员密码；
3. 进入 app。之后浏览器会带 cookie 连接 API 和 SSE；保持“Remember this device”勾选即可在重启服务或关闭浏览器后免登录，退出登录会同时撤销该设备。

Cloudflare quick tunnel 本身通常没有额外的身份访问策略；应用密码是这一层的边界。长期使用建议叠加 Cloudflare Access（需要自己的域名）。

#### ngrok

```sh
ngrok http 4318
```

打开 https 地址，走同样的登录页。可以叠加 ngrok 的访问策略作为额外一层。

#### Tailscale

- `tailscale serve --bg 4318`：通常只在 tailnet 内可见；
- `tailscale funnel 4318`：暴露到公网，仍会要求应用密码。

### Origin 403

隧道通常会传递 `Host` / `X-Forwarded-Host` 和 `X-Forwarded-Proto`。应用据此判断 API 请求是否与公开 URL 同源。如果隧道把它们改写了，POST 可能返回：

```json
{ "error": "This workspace API rejected the browser origin." }
```

这时把浏览器地址栏中的 origin（只含协议 + 域名，不含路径）写入环境变量并重启 API：

```sh
MAGICHAND_PUBLIC_ORIGINS=https://xxxx.trycloudflare.com
```

多个 origin 用逗号分隔。

## 4. 密码管理

登录后在 `Runtime → Password & access`（或 `/__gate`）管理：

| 操作 | 位置 | 行为 |
|---|---|---|
| 修改密码 | localhost 的 `/__gate` | 需要当前密码 + 新密码两次确认；成功后会**让其他所有已登录浏览器失效**，当前浏览器拿到新 session |
| 退出登录 | `/__gate` 的 Sign out | 清除当前浏览器 session |
| 查看远程会话 | 公网登录后的 `/__gate` | 只能退出；**改密码只在 localhost 可用**，避免公网测试者修改管理员密码 |

- 修改密码只允许从 localhost 发起。远程登录者无法改密码。
- 新密码至少 12 位；哈希参数为 scrypt `N=32768, r=8, p=1`，每次写入用新的 16 字节随机盐。
- 登录失败按客户端 IP 限速：10 分钟内累计 5 次错误后锁定 5 分钟，并返回 `Retry-After`。
- 本地改密码后，所有其他浏览器（包括公网测试者）会立即失效；把新密码告知受信任的测试者即可。
- 密码文件权限为 `0600`，位于 git 忽略的 `.magichand/`。

### 忘记密码 / 重置密码

1. 先停掉 API 和公网入口（隧道或 nginx 路由）；
2. 删除密码文件：
   ```sh
   rm .magichand/auth.json
   # 如果设置过 MAGICHAND_AUTH_FILE，删除对应文件
   ```
3. 重启 API，在 **localhost** 打开 `http://127.0.0.1:4318/__gate` 重新设置；
4. 再次开启公网入口。

不要用 API 进程以外的方式在服务运行时直接替换密码文件；当前进程的 session 只保存在内存中，重启后全部失效。

> 本地访问者可以在文件系统上删除密码文件，因此这个方案的保护对象是“公网 / 共享入口”，不是本机恶意用户。

## 5. 建议的验证

从另一台机器或隐身窗口：

```sh
curl -i https://<host>/                 # 200：登录页（API 仍未授权）
curl -i https://<host>/api/state        # 401：JSON
```

登录后，在浏览器里能看到森林；`https://<host>/__gate` 只显示 “You are signed in.” 和 Sign out，不会显示 Change password 表单。

没有密码时访问公开 Host：

```sh
curl -i https://<host>/                 # 403：No access password configured
```

## 6. 测试结束后的清理

1. Ctrl-C 停掉 tunnel；
2. Ctrl-C 停掉 API；
3. 修改密码，或停掉 API 后删除 `auth.json`；
4. 若测试过真实 DSH，清理测试工作区、隔离 DSH home 和 `.magichand/state.live.json`；
5. 重启服务后旧内存 session 全部失效。

## 7. 不要做的事

- 不要把 API 进程改成 bind `0.0.0.0`；当前代码没有提供这个选项，服务固定绑定 loopback；
- 不要把 Vite 的 `5173` 开发服务器直接挂到公网；
- 不要在未设置密码时开放任何公网入口（隧道或 nginx）；
- 不要把真实 DSH 指向个人主目录；
- 不要把密码、cookie、`.env`、`.magichand/auth.json` 提交到 git 或发到公开聊天；
- 不要让多个正在运行的实例同时管理同一个 `MAGICHAND_AUTH_FILE`：密码变更不会跨进程同步 session，改完密码请重启其他实例。
