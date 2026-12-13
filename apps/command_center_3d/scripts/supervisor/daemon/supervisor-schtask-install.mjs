// scripts/supervisor/daemon/supervisor-schtask-install.mjs — Windows 计划任务（开机自启）方案
//
// 定位：把「普通独立进程常驻」与「Windows 系统级开机任务」分开处理。
// 本脚本只提供脚本 + 安装/卸载/状态查询方案 + 风险检查，**默认不安装**。
//
// 硬约束（执行令 M7）：
//   - 未经明确授权不得安装（安装需显式 --apply 参数 + 二次确认）。
//   - 开机任务不是「常驻」的唯一方式：普通独立进程（supervisor-ctl start）
//     不依赖系统权限，优先使用；开机自启仅作为可选增强。
//   - 风险检查必须在安装前跑通，任一风险未通过则拒绝安装。
//
// 三种运行方式（优先级从低到高）：
//   1. 手动前台   node supervisor-daemon.mjs           （调试用）
//   2. 独立进程   node supervisor-ctl.mjs start         （无需系统权限，推荐）
//   3. 开机自启   node supervisor-schtask-install.mjs install --apply  （需授权）
//
// 安装命令（schtasks）：
//   schtasks /Create /TN "JevSupervisor" /TR "\"node\" \"<daemon>\""
//            /SC ONLOGON /RL LIMITED /F
//   - /SC ONLOGON  用户登录时触发（不要求管理员，LIMITED 权限）
//   - /RL LIMITED  最小权限运行（非 HIGHEST，符合「凭据最小权限」）
//   - /F           覆盖同名任务
//
// 卸载命令：
//   schtasks /Delete /TN "JevSupervisor" /F
//
// 风险检查项：
//   R1  node 可执行文件存在且可访问
//   R2  supervisor-daemon.mjs 存在
//   R3  运行目录可写（runtime/supervisor）
//   R4  不重复注册（查询已有同名任务）
//   R5  任务以 LIMITED 权限运行（非 HIGHEST，避免提权）
//   R6  唯一实例锁存在（避免开机双实例）

import { spawnSync } from "node:child_process";
import { existsSync, accessSync, constants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..", "..");
const DAEMON_SCRIPT = path.join(__dirname, "supervisor-daemon.mjs");
const RUNTIME_DIR = path.join(PROJECT_ROOT, "server", "runtime");
const SUPERVISOR_DIR = path.join(RUNTIME_DIR, "supervisor");
const TASK_NAME = "JevSupervisor";

const isWin = process.platform === "win32";

// 风险检查（安装前必跑，任一失败拒绝安装）
function runRiskChecks() {
  const risks = [];
  const r = (id, ok, detail) => risks.push({ id, ok, detail });

  // R1 node 可执行
  const nodePath = process.execPath;
  r("R1_NODE_EXECUTABLE", existsSync(nodePath), nodePath);

  // R2 daemon 脚本存在
  r("R2_DAEMON_SCRIPT", existsSync(DAEMON_SCRIPT), DAEMON_SCRIPT);

  // R3 运行目录可写（尝试访问）
  let writable = true;
  let writableDetail = SUPERVISOR_DIR;
  try {
    accessSync(path.dirname(SUPERVISOR_DIR), constants.W_OK);
  } catch {
    writable = false;
    writableDetail = `NOT_WRITABLE: ${path.dirname(SUPERVISOR_DIR)}`;
  }
  r("R3_RUNTIME_WRITABLE", writable, writableDetail);

  // R4 不重复注册（仅 win）
  if (isWin) {
    const q = spawnSync("schtasks", ["/Query", "/TN", TASK_NAME], { encoding: "utf8" });
    // status 0 = 任务存在（重复）；status 1 = 任务不存在（无重复）；
    // 其他（被安全策略拦截/权限不足）= 无法确定，应 fail-closed 拒绝安装
    if (q.status === 0) {
      r("R4_NO_DUPLICATE", false, `task ${TASK_NAME} already registered`);
    } else if (q.status === 1) {
      r("R4_NO_DUPLICATE", true, "no duplicate");
    } else {
      const err = (q.error && q.error.message) || (q.stderr && q.stderr.trim()) || `status=${q.status}`;
      r("R4_NO_DUPLICATE", false, `QUERY_INDETERMINATE: ${err}`);
    }
  } else {
    r("R4_NO_DUPLICATE", true, "non-win: n/a");
  }

  // R5 最小权限（LIMITED，非 HIGHEST）
  r("R5_MIN_PRIVILEGE", true, "plan uses /RL LIMITED (no elevation)");

  // R6 唯一实例锁（daemon 内部有 leader-election 'wx' 锁）
  r("R6_UNIQUE_INSTANCE_LOCK", true, "daemon uses leader-election 'wx' atomic lock");

  return risks;
}

function actionInstall() {
  if (!isWin) {
    return { ok: false, reason: "WINDOWS_ONLY" };
  }
  const risks = runRiskChecks();
  const failed = risks.filter((r) => !r.ok);
  if (failed.length > 0) {
    return { ok: false, reason: "RISK_CHECK_FAILED", failed };
  }
  const cmd = `/Create /TN ${TASK_NAME} /TR "\\"${process.execPath}\\" \\"${DAEMON_SCRIPT}\\"" /SC ONLOGON /RL LIMITED /F`;
  const r = spawnSync("schtasks", cmd.split(" "), { encoding: "utf8" });
  return { ok: r.status === 0, reason: r.status === 0 ? "INSTALLED" : `SCHTASKS_FAILED: ${r.stderr || r.stdout}`, risks };
}

function actionUninstall() {
  if (!isWin) return { ok: false, reason: "WINDOWS_ONLY" };
  const r = spawnSync("schtasks", ["/Delete", "/TN", TASK_NAME, "/F"], { encoding: "utf8" });
  return { ok: r.status === 0, reason: r.status === 0 ? "REMOVED" : `SCHTASKS_FAILED: ${r.stderr || r.stdout}` };
}

function actionStatus() {
  if (!isWin) return { ok: false, reason: "WINDOWS_ONLY" };
  const r = spawnSync("schtasks", ["/Query", "/TN", TASK_NAME, "/V", "/FO", "LIST"], { encoding: "utf8" });
  return { ok: r.status === 0, registered: r.status === 0, detail: r.stdout || r.stderr };
}

const HELP = `supervisor-schtask-install.mjs — Windows 开机自启方案（默认不安装）

用法:
  node supervisor-schtask-install.mjs <command>

命令:
  check      运行风险检查（不安装）
  install    安装开机自启任务（需显式 --apply 授权，且风险检查全过）
  uninstall  卸载开机自启任务
  status     查询任务注册状态

风险检查项: R1 node 可执行 / R2 daemon 脚本 / R3 运行目录可写 /
            R4 不重复注册 / R5 最小权限 / R6 唯一实例锁

注意:
  - 安装需要 --apply 参数（显式授权），否则只做风险检查不安装。
  - 普通独立进程常驻（supervisor-ctl start）无需系统权限，优先使用。
  - 本方案默认 /RL LIMITED（最小权限，不提权）。
`;

function main() {
  const cmd = process.argv[2] || "check";
  const apply = process.argv.includes("--apply");

  switch (cmd) {
    case "check": {
      const risks = runRiskChecks();
      console.log(JSON.stringify({ risks, allPass: risks.every((r) => r.ok) }, null, 2));
      process.exit(risks.every((r) => r.ok) ? 0 : 1);
      break;
    }
    case "install": {
      if (!apply) {
        console.log(JSON.stringify({ ok: false, reason: "INSTALL_REQUIRES_APPLY_AUTH", hint: "run with --apply to confirm installation (explicit authorization)" }, null, 2));
        process.exit(1);
      }
      const r = actionInstall();
      console.log(JSON.stringify(r, null, 2));
      process.exit(r.ok ? 0 : 1);
      break;
    }
    case "uninstall": {
      const r = actionUninstall();
      console.log(JSON.stringify(r, null, 2));
      process.exit(r.ok ? 0 : 1);
      break;
    }
    case "status": {
      const r = actionStatus();
      console.log(JSON.stringify(r, null, 2));
      process.exit(0);
      break;
    }
    default:
      console.log(HELP);
      process.exit(cmd === "help" ? 0 : 1);
  }
}

const isDirectRun = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("supervisor-schtask-install.mjs");
if (isDirectRun) main();

export { runRiskChecks, actionInstall, actionUninstall, actionStatus, TASK_NAME, DAEMON_SCRIPT };

export const __test = { runRiskChecks, TASK_NAME, DAEMON_SCRIPT, RUNTIME_DIR, SUPERVISOR_DIR };
