// scripts/supervisor/daemon/node-fs.mjs — node:fs 到 supervisor fsImpl 契约的适配器
//
// 定位：把真实的 node:fs 包装成 core.mjs 依赖注入的 fsImpl 契约，让 supervisor
// 骨架（原本用内存 fixture 测试）能在真实磁盘上运行 24/7 守护进程。
//
// 契约对齐 core.mjs createMemoryFs 的注入接口（existsSync/readFileSync/writeFileSync/
// appendFileSync/unlinkSync/renameSync/openSync/closeSync/writeSync/fsyncSync/
// truncateSync/statSync/mkdirSync）。真实磁盘上：
//   - openSync('wx') 原子排他创建（租约选举）
//   - writeSync 用 O_APPEND 语义（账本 append-only）
//   - fsyncSync 真正落盘（幂等账本写前意图）

import * as realFs from "node:fs";

export function createNodeFs() {
  return {
    existsSync: (p) => realFs.existsSync(p),
    readFileSync: (p, encoding) => realFs.readFileSync(p, encoding),
    writeFileSync: (p, data) => realFs.writeFileSync(p, data),
    appendFileSync: (p, data) => realFs.appendFileSync(p, data),
    unlinkSync: (p) => realFs.unlinkSync(p),
    renameSync: (a, b) => realFs.renameSync(a, b),
    openSync: (p, flags) => realFs.openSync(p, flags),
    closeSync: (fd) => realFs.closeSync(fd),
    writeSync: (fd, data) => realFs.writeSync(fd, data),
    fsyncSync: (fd) => realFs.fsyncSync(fd),
    truncateSync: (p, len) => realFs.truncateSync(p, len),
    statSync: (p) => {
      const st = realFs.statSync(p);
      return { size: st.size, byteLength: st.size, mtimeMs: st.mtimeMs };
    },
    mkdirSync: (p, opts) => realFs.mkdirSync(p, { recursive: true, ...opts }),
  };
}
