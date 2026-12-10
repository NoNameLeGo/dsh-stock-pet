# 23 · 请求闸门（Host / Origin 栅栏）

> 起因：awesome-dsh-plugin#22049 合入后，列表维护者在 `7b44b90bd9` 里给条目补了一句告示 ——
> 「注册了 `webServer` 路由且未接入 DSH 宿主准入层、亦未将 `engines.dsh` 限定为 `>=0.2.3`，
> 浏览器中打开的任意网页都可能直接调用」。
>
> 这句话是对的，而且比文案更严重：`/dsh-stock-pet/*` 里有下单、出入金、改配置、回测等**写**接口。

## 一、事实核对（2026-12-10）

在**运行中的宿主**上实测（`curl`，不带任何凭据）：

| 请求 | 结果 |
| --- | --- |
| `GET /dsh-stock-pet/ping` | **200**，直接回账本 / 行情状态 |
| `GET /dsh-stock-pet/ping` + `Host: evil.example:11951` | **200** |
| `GET /`（宿主自己的页面） | 401 |
| `GET /api/`（宿主的 API 桥） | 401 |

宿主的保护层在工作，**但只保护它自己注册的路由**。查上游源码可以解释为什么：

- `dsh-v0.2.2-rc.5`：`packages/host/webserver/src/index.ts` 里**没有** `auth` 概念，
  `register(route)` 收下 `{ kind, path, handler }` 就把请求交给 handler，没有任何来源 / 凭据检查。
- `dsh-v0.2.3-alpha.4`：路由类型多了 `auth?: WebAuthenticationRule`，
  匹配后先走 `authorize(request, policy)`（**默认 `required`**），
  拒绝就回 401 / 403 / 503，放行才把 Peer 作为 handler 的第三个参数传进来。

也就是说：**上游的修法就是维护者说的那句** —— 0.2.3 起插件路由自动过宿主准入；
0.2.2 及更早，宿主根本给不出这道检查。

## 二、我们的做法

两件事一起做，让「任意网页能打写接口」在每个宿主版本上都不成立：

1. **显式声明准入**：注册路由时写死 `auth: "required"`
   （0.2.3+ 的默认值，写出来是为了让契约在代码里可见；0.2.2 会忽略该字段）。
2. **自带一道闸门**：`lib/guard.js`（纯函数、不读盘、不出网）在 handler 最前面判三件事：

   | 判定 | 挡住什么 |
   | --- | --- |
   | `Host` 必须是环回地址 / 宿主自己的 origin / 显式信任的 authority | DNS rebinding（`evil.com` 解析到 127.0.0.1 时 Host 仍是 evil.com） |
   | `Origin`（浏览器在跨源与所有 POST 上必带）必须与 `Host` 完全一致 | 任意网页的跨源 `fetch`（含 `POST /order`、`/cash`、`/config`） |
   | `Sec-Fetch-Site: cross-site` 直接拒 | 没带 Origin 的跨站 GET |

   宿主 0.2.3+ 已经给过 `peer` 的请求不再重复判（那份来源检查宿主做过了）；
   `getOrigin()` 在端口绑定前会抛，闸门内部兜住；
   闸门自己出异常时**按拒绝处理**（宁可不服务，也不让写接口裸奔）。

3. **不改宿主版本下限**。`engines.dsh` 仍是 `>=0.2.0-rc.1`：闸门让老宿主也安全，
   而把下限抬到 `>=0.2.3` 会让所有跑 0.2.2 稳定版的人装不上
   （写这份文档时 0.2.3 只有 alpha）。维护者给的另一条路（「限定宿主版本」）因此不需要走。

## 三、验证

离线（`npm test`，第 15 段，全不出网）：

- `test/guard-smoke.mjs`：归一化 / 同源放行 / 跨源 POST 拒 / 本机另一个端口也拒 /
  DNS rebinding 拒 / `Sec-Fetch-Site` 拒 / 宿主已准入的不重复判 / `Origin: null`（桌面 file://）放行 /
  无头对象不判 / 局域网 origin 放行 / `getOrigin()` 抛异常不影响 / 信任白名单。
- `test/host-smoke.mjs`：走真 handler 验三个方向 —— 跨源 POST 403、rebinding 403、同源 200；
  并断言注册的路由带 `auth: "required"`。

真机（宿主重载插件后）：

```bash
curl -s -o /dev/null -w "%{http_code}\n" -H "Origin: https://evil.example" \
  http://127.0.0.1:11951/dsh-stock-pet/ping     # 期望 403
curl -s -o /dev/null -w "%{http_code}\n" -H "Host: evil.example:11951" \
  -H "Origin: http://evil.example:11951" \
  http://127.0.0.1:11951/dsh-stock-pet/ping     # 期望 403
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:11951/dsh-stock-pet/ping   # 期望 200
```

## 四、还剩下的边界（诚实写清）

- **闸门判来源，不认身份**：页面里同源的另一段脚本（别的插件）仍然能调这些接口 ——
  那种区分只有宿主的 Owner Peer 能做，得宿主 >= 0.2.3 才有。
- **反向代理 / hosts 别名**：Host 不是环回也不是宿主 origin 时会被拒；
  需要的话用 `DSH_STOCK_PET_TRUSTED_HOSTS`（逗号分隔的 `host:port`）显式放行。
- 闸门只看 `Host` / `Origin` / `Sec-Fetch-Site` 三个头，不解析正文；正文校验仍在各路由自己身上
  （`MAX_BODY_BYTES`、字段校验、`confirm` 等）。
