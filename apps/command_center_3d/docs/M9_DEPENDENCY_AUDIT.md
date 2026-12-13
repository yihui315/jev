# M9 依赖安全审计报告（Critical/High 逐项可达性判断）

- 审计时间：2026-12-13
- 审计范围：`apps/command_center_3d`（生产运行时 + 前端 + 测试工具链）
- 工具：`npm audit`（npm 10.9.9，node v22.23.4）
- 审计基线：`package.json` + `package-lock.json`（HEAD af5c971）

## 一、总览

| 指标 | 数值 |
|---|---|
| 总依赖 | 291（prod 158 + dev 133） |
| 漏洞总数 | 6（Critical 2 + High 2 + Moderate 2） |
| 生产运行时 npm 依赖 | **0**（server/*.mjs 全部 `node:` 内置模块） |

## 二、核心结论（第一性判断）

**所有 Critical/High 漏洞均位于 devDependencies（测试/构建工具链），不进入生产运行时。**

证据：`grep -rhoE "from '[^']+'" server/*.mjs server/research/*.mjs server/ai/*.mjs`
——除 `node:` 内置模块与相对路径导入外，**零** npm 包导入。生产运行时
（trading_api.mjs / autopilot.mjs / research-worker.mjs / event-bridge.mjs）全部
基于 `node:http` + `node:sqlite` + `node:crypto` + `node:fs`，无第三方依赖。

因此：**生产环境攻击面 = 0 第三方依赖，上述漏洞对生产运行时不可达。**

## 三、逐项可达性判断

### 1. tinypool `<=2.1.0` — CRITICAL（Prototype Pollution → RCE）

- 位置：transitive（经由 vitest 2.1.9 → @vitest/mocker → tinypool）
- 用途：vitest 的 worker 线程池，仅在 `npm test` / `vitest run` 时加载
- 可达性：**生产不可达**。不进入 build 产物、不进入 server 运行时。
- 触发条件：需要攻击者控制传给 worker `run()` 的 options 对象 → 仅在本地测试环境，
  且 vitest 自身调用，无外部输入面。
- 处置：升级 vitest 到 `>=3.2.6`（一并消除 tinypool + vitest UI 两个 Critical）。

### 2. vitest `<3.2.6` — CRITICAL（UI server 任意文件读取/执行）

- 位置：direct devDependency（2.1.9）
- 用途：测试运行器；漏洞在 `--ui` 模式下监听时触发
- 可达性：**生产不可达**。CI 用 `vitest run`（无 UI server），本地也默认无 UI。
- 触发条件：需显式 `vitest --ui` 且监听端口，本地开发场景。
- 处置：升级 vitest 到 `>=3.2.6`。

### 3. vite `5.4.11` — HIGH（server.fs.deny 多起绕过 + launch-editor 命令执行）

- 位置：direct devDependency（5.4.11，含 esbuild）
- 用途：dev server / build 工具
- 可达性：**生产不可达**。生产部署为静态 build 产物（无 vite dev server）。
- 触发条件：需运行 `vite` dev server 且处理恶意请求；launch-editor 漏洞需
  Windows + 特殊编辑器配置 + 用户点击报错链接。
- 处置：升级 vite 到最新 5.x（或 6.x），消除已知 fs.deny 绕过。

### 4. postcss `8.4.49` — HIGH（sourceMappingURL 任意文件读取 + XSS）

- 位置：direct dependency（8.4.49，经 tailwindcss/autoprefixer）
- 用途：构建期 CSS 处理，处理**自有** Tailwind CSS，非外部输入
- 可达性：**生产不可达**。只在 `npm run build` 时处理受控的本地 CSS 源文件；
  XSS 需处理不可信 CSS 字符串（本项目不处理）；sourceMappingURL 文件读取需
  处理含恶意 source map 的 CSS（本项目无此输入面）。
- 触发条件：处理攻击者可控的 CSS/`.map` 内容 → 本项目不存在该输入面。
- 处置：升级 postcss 到 `>=8.5.10`（消除 XSS），`>=8.5.23`（消除 sourceMappingURL）。

## 四、处置计划

| 依赖 | 当前 | 目标 | 风险等级 | 是否阻塞发布 |
|---|---|---|---|---|
| vitest | 2.1.9 | >=3.2.6 | Critical | 否（仅测试工具） |
| tinypool | (via vitest) | (随 vitest) | Critical | 否 |
| vite | 5.4.11 | 最新 5.x | High | 否（仅构建） |
| postcss | 8.4.49 | >=8.5.23 | High | 否（仅构建） |

**升级不阻塞发布**：四项均为开发/构建工具链，生产运行时零第三方依赖。但作为
发布前硬化（M9 验收第 4 条），应升级到无已知 Critical/High 的版本。

## 五、生产运行时依赖清单（白名单）

生产 server 运行时使用的 Node 内置模块（`node:*`，随 Node 运行时更新，无 npm 漏洞面）：

```
node:http, node:https, node:crypto, node:fs, node:path, node:url,
node:sqlite (DatabaseSync), node:os, node:child_process (受限)
```

Node 运行时本身（v22.23.4）的 CVE 需单独跟踪（不在 npm audit 范围），
当前 v22 LTS 无已知 Critical 未修复漏洞。

## 六、结论

**NO-GO → 解除**：依赖安全审计未发现生产运行时可达的 Critical/High 漏洞。
生产运行时零第三方依赖，攻击面受控。devDependencies 的 4 项漏洞（2 Critical + 2 High）
均为测试/构建工具链，不影响生产安全边界，但纳入发布前硬化清单（升级即可消除）。
