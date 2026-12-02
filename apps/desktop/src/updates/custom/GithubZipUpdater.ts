// @effect-diagnostics nodeBuiltinImport:off globalFetch:off -- 免证书 macOS 更新器需直接调用 Node 文件/进程与流式 fetch 下载重定向的 GitHub Release ZIP 资产。
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { DesktopRuntimeInfo, DesktopUpdateChannel } from "@t3tools/contracts";
import { desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export interface GithubReleaseAsset {
  readonly id: number;
  readonly name: string;
  readonly size: number;
  readonly browser_download_url: string;
  readonly url: string;
}

export interface GithubReleaseRecord {
  readonly tag_name: string;
  readonly name?: string | null;
  readonly body?: string | null;
  readonly draft?: boolean;
  readonly prerelease?: boolean;
  readonly published_at?: string | null;
  readonly assets: ReadonlyArray<GithubReleaseAsset>;
}

export interface GithubZipReleaseCandidate {
  readonly version: string;
  readonly tagName: string;
  readonly releaseName: string;
  readonly releaseNotes: string;
  readonly releaseDate: string | undefined;
  readonly assetId: number;
  readonly assetName: string;
  readonly assetSize: number;
  readonly browserDownloadUrl: string;
  readonly apiAssetUrl: string;
}

export interface GithubZipDownloadedUpdate {
  readonly version: string;
  readonly zipPath: string;
  readonly extractedAppPath: string;
}

export class GithubZipUpdateError extends Schema.TaggedError<GithubZipUpdateError>()(
  "GithubZipUpdateError",
  {
    operation: Schema.Literals(["check", "download", "install"]),
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export interface GithubZipFeedTarget {
  readonly owner: string;
  readonly repo: string;
}

/** 仅在 macOS 打包版且指向个人 Fork（或显式开关）时启用免证书 GitHub ZIP 更新器。 */
export function resolveUnsignedMacGithubFeed(input: {
  readonly platform: NodeJS.Platform;
  readonly isPackaged: boolean;
  readonly isDevelopment: boolean;
  readonly mockUpdates: boolean;
  readonly policyFeedUrl: string | undefined;
  readonly appUpdateYml: Readonly<Record<string, string>> | undefined;
  readonly envFlag?: string | undefined;
}): GithubZipFeedTarget | null {
  if (
    input.platform !== "darwin" ||
    !input.isPackaged ||
    input.isDevelopment ||
    input.mockUpdates ||
    input.policyFeedUrl !== undefined
  ) {
    return null;
  }
  const flag = input.envFlag?.trim();
  if (flag === "0" || flag === "false") return null;

  const yml = input.appUpdateYml;
  if (!yml || yml["provider"] !== "github") return null;
  const owner = yml["owner"]?.trim();
  const repo = yml["repo"]?.trim();
  if (!owner || !repo) return null;

  const explicitlyEnabled = flag === "1" || flag === "true";
  if (!explicitlyEnabled && owner.toLowerCase() === "pingdotgg") {
    return null;
  }
  return { owner, repo };
}

function normalizeTagToVersion(tag: string): string | null {
  const cleaned = tag.trim().replace(/^v/i, "");
  return /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(cleaned) ? cleaned : null;
}

function targetArchForMac(runtimeInfo: DesktopRuntimeInfo): "arm64" | "x64" {
  return runtimeInfo.hostArch === "arm64" ? "arm64" : "x64";
}

function findMatchingMacZipAsset(
  assets: ReadonlyArray<GithubReleaseAsset>,
  arch: "arm64" | "x64",
): GithubReleaseAsset | undefined {
  const candidates = assets.filter((asset) => {
    const lower = asset.name.toLowerCase();
    if (!lower.endsWith(".zip")) return false;
    if (lower.includes("win32") || lower.includes("linux") || lower.includes("cli")) return false;
    return lower.includes(arch) || lower.includes("universal");
  });
  return (
    candidates.find(
      (asset) => /^t3-code-/i.test(asset.name) && asset.name.toLowerCase().includes(arch),
    ) ??
    candidates.find((asset) => asset.name.toLowerCase().includes(arch)) ??
    candidates[0]
  );
}

export function selectMatchingGithubRelease(
  releases: ReadonlyArray<GithubReleaseRecord>,
  input: {
    readonly currentVersion: string;
    readonly channel: DesktopUpdateChannel;
    readonly targetArch: "arm64" | "x64";
    readonly allowDowngrade: boolean;
  },
): GithubZipReleaseCandidate | null {
  let best: GithubZipReleaseCandidate | null = null;

  for (const release of releases) {
    if (release.draft === true) continue;
    const version = normalizeTagToVersion(release.tag_name);
    if (version === null) continue;

    const releaseChannel =
      release.prerelease === true || desktopUpdateChannelOf(version) === "nightly"
        ? "nightly"
        : "latest";
    if (releaseChannel !== input.channel) continue;

    const cmp = compareSemverVersions(version, input.currentVersion);
    if (!input.allowDowngrade && cmp <= 0) continue;
    if (input.allowDowngrade && cmp === 0) continue;

    const asset = findMatchingMacZipAsset(release.assets, input.targetArch);
    if (!asset) continue;

    if (best === null || compareSemverVersions(version, best.version) > 0) {
      best = {
        version,
        tagName: release.tag_name,
        releaseName: release.name?.trim() || release.tag_name,
        releaseNotes: release.body ?? "",
        releaseDate: release.published_at ?? undefined,
        assetId: asset.id,
        assetName: asset.name,
        assetSize: asset.size,
        browserDownloadUrl: asset.browser_download_url,
        apiAssetUrl: asset.url,
      };
    }
  }

  return best;
}

/** 从打包后 Electron 的 `resourcesPath` 向上定位宿主 `.app` 根目录。 */
export function resolveMacAppBundlePath(resourcesPath: string): string | null {
  let current = NodePath.resolve(resourcesPath);
  for (let depth = 0; depth < 6; depth += 1) {
    if (current.endsWith(".app")) return current;
    const parent = NodePath.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** 生成脱离主进程的 macOS 原子替换、去隔离标记并自动重启脚本。 */
export function buildMacReplaceScript(input: {
  readonly pid: number;
  readonly appBundlePath: string;
  readonly stagedAppPath: string;
  readonly backupPath: string;
  readonly cleanupDir: string;
  readonly logPath: string;
}): string {
  return [
    "#!/bin/sh",
    "set -u",
    `LOG=${shellQuote(input.logPath)}`,
    `APP=${shellQuote(input.appBundlePath)}`,
    `STAGED=${shellQuote(input.stagedAppPath)}`,
    `BACKUP=${shellQuote(input.backupPath)}`,
    `CLEANUP=${shellQuote(input.cleanupDir)}`,
    `PID=${String(input.pid)}`,
    'exec >>"$LOG" 2>&1',
    'echo "[github-zip-updater] waiting for pid $PID to exit"',
    "i=0",
    'while kill -0 "$PID" 2>/dev/null && [ "$i" -lt 60 ]; do',
    "  sleep 0.5",
    "  i=$((i + 1))",
    "done",
    'if [ ! -f "$STAGED/Contents/Info.plist" ]; then',
    '  echo "[github-zip-updater] staged app invalid: $STAGED"',
    "  exit 1",
    "fi",
    'rm -rf "$BACKUP"',
    'if [ -d "$APP" ]; then',
    '  mv "$APP" "$BACKUP" || exit 1',
    "fi",
    'if ! mv "$STAGED" "$APP"; then',
    '  echo "[github-zip-updater] move failed, rolling back"',
    '  [ -d "$BACKUP" ] && mv "$BACKUP" "$APP"',
    "  exit 1",
    "fi",
    'xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true',
    'open -n "$APP"',
    'rm -rf "$BACKUP" "$CLEANUP" 2>/dev/null || true',
    'echo "[github-zip-updater] update applied successfully"',
    "",
  ].join("\n");
}

async function readOptionalGithubToken(baseDir: string): Promise<string | undefined> {
  const fromEnv = process.env["T3CODE_GITHUB_UPDATE_TOKEN"]?.trim();
  if (fromEnv) return fromEnv;
  const tokenFile = NodePath.join(baseDir, "github-update-token");
  try {
    const raw = await NodeFSP.readFile(tokenFile, "utf-8");
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

async function findExtractedAppBundle(dir: string): Promise<string | null> {
  const entries = await NodeFSP.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name.endsWith(".app")) {
      const candidate = NodePath.join(dir, entry.name);
      const plist = NodePath.join(candidate, "Contents", "Info.plist");
      if (NodeFS.existsSync(plist)) {
        return candidate;
      }
    }
  }
  return null;
}

function runDittoExtract(zipPath: string, targetDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn("/usr/bin/ditto", ["-x", "-k", zipPath, targetDir], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ditto failed with exit code ${code}: ${stderr.trim()}`));
    });
  });
}

export interface GithubZipUpdaterController {
  readonly check: (input: {
    readonly channel: DesktopUpdateChannel;
    readonly allowDowngrade: boolean;
  }) => Effect.Effect<GithubZipReleaseCandidate | null, GithubZipUpdateError>;
  readonly download: (input: {
    readonly candidate: GithubZipReleaseCandidate;
    readonly onProgress: (percent: number) => void;
  }) => Effect.Effect<GithubZipDownloadedUpdate, GithubZipUpdateError>;
  readonly install: (
    downloaded: GithubZipDownloadedUpdate,
  ) => Effect.Effect<void, GithubZipUpdateError>;
}

async function fetchGithubReleasesForCheck(input: {
  readonly target: GithubZipFeedTarget;
  readonly currentVersion: string;
  readonly baseDir: string;
  readonly channel: DesktopUpdateChannel;
  readonly targetArch: "arm64" | "x64";
  readonly allowDowngrade: boolean;
}): Promise<GithubZipReleaseCandidate | null> {
  const token = await readOptionalGithubToken(input.baseDir);
  const url = `https://api.github.com/repos/${encodeURIComponent(input.target.owner)}/${encodeURIComponent(input.target.repo)}/releases?per_page=20`;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": `T3-Code/${input.currentVersion}`,
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const response = await fetch(url, { headers });
  if (!response.ok) {
    throw new Error(`GitHub Releases API returned HTTP ${response.status}.`);
  }
  const releases = (await response.json()) as ReadonlyArray<GithubReleaseRecord>;
  if (!Array.isArray(releases)) {
    throw new Error("GitHub Releases API returned unexpected payload.");
  }
  return selectMatchingGithubRelease(releases, {
    currentVersion: input.currentVersion,
    channel: input.channel,
    targetArch: input.targetArch,
    allowDowngrade: input.allowDowngrade,
  });
}

async function downloadAndExtractGithubAsset(input: {
  readonly currentVersion: string;
  readonly baseDir: string;
  readonly updatesRootDir: string;
  readonly candidate: GithubZipReleaseCandidate;
  readonly onProgress: (percent: number) => void;
}): Promise<GithubZipDownloadedUpdate> {
  const token = await readOptionalGithubToken(input.baseDir);
  const stageDir = NodePath.join(input.updatesRootDir, input.candidate.version);
  const extractDir = NodePath.join(stageDir, "extracted");
  const zipPath = NodePath.join(stageDir, input.candidate.assetName);

  await NodeFSP.rm(stageDir, { recursive: true, force: true });
  await NodeFSP.mkdir(extractDir, { recursive: true });

  // 私有仓库必须经 API Asset URL + octet-stream 鉴权下载；公开仓库直连 browser_download_url。
  const downloadUrl = token ? input.candidate.apiAssetUrl : input.candidate.browserDownloadUrl;
  const headers: Record<string, string> = {
    "User-Agent": `T3-Code/${input.currentVersion}`,
    ...(token
      ? {
          Authorization: `Bearer ${token}`,
          Accept: "application/octet-stream",
        }
      : {}),
  };

  const response = await fetch(downloadUrl, { headers, redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download update asset (HTTP ${response.status}).`);
  }

  const totalBytes =
    Number(response.headers.get("content-length")) || input.candidate.assetSize || 0;
  const fileStream = NodeFS.createWriteStream(zipPath);
  const reader = response.body.getReader();
  let downloadedBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        downloadedBytes += value.byteLength;
        if (!fileStream.write(value)) {
          await new Promise<void>((resolve) => fileStream.once("drain", resolve));
        }
        if (totalBytes > 0) {
          input.onProgress(Math.min(99, (downloadedBytes / totalBytes) * 100));
        }
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      fileStream.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
  }

  await runDittoExtract(zipPath, extractDir);
  const extractedAppPath = await findExtractedAppBundle(extractDir);
  if (!extractedAppPath) {
    throw new Error("Downloaded zip archive does not contain a valid macOS .app bundle.");
  }
  input.onProgress(100);
  return {
    version: input.candidate.version,
    zipPath,
    extractedAppPath,
  };
}

async function spawnMacReplaceHelper(input: {
  readonly updatesRootDir: string;
  readonly resourcesPath: string;
  readonly logDir: string;
  readonly downloaded: GithubZipDownloadedUpdate;
  readonly backupTimestampMs: number;
}): Promise<void> {
  const appBundlePath = resolveMacAppBundlePath(input.resourcesPath);
  if (!appBundlePath) {
    throw new Error(`Could not determine macOS .app bundle path from ${input.resourcesPath}.`);
  }
  if (
    !NodeFS.existsSync(NodePath.join(input.downloaded.extractedAppPath, "Contents", "Info.plist"))
  ) {
    throw new Error(`Extracted app bundle is missing at ${input.downloaded.extractedAppPath}.`);
  }

  await NodeFSP.mkdir(input.updatesRootDir, { recursive: true });
  await NodeFSP.mkdir(input.logDir, { recursive: true });

  const scriptPath = NodePath.join(input.updatesRootDir, "apply-update.sh");
  const backupPath = `${appBundlePath}.backup-${input.backupTimestampMs}`;
  const cleanupDir = NodePath.dirname(NodePath.dirname(input.downloaded.extractedAppPath));
  const logPath = NodePath.join(input.logDir, "github-zip-updater.log");

  const script = buildMacReplaceScript({
    pid: process.pid,
    appBundlePath,
    stagedAppPath: input.downloaded.extractedAppPath,
    backupPath,
    cleanupDir,
    logPath,
  });
  await NodeFSP.writeFile(scriptPath, script, { mode: 0o755 });

  const helper = NodeChildProcess.spawn("/bin/sh", [scriptPath], {
    detached: true,
    stdio: "ignore",
  });
  helper.unref();
}

/** 创建适用于免证书 macOS 打包版的 GitHub Releases ZIP 更新控制器（同时兼容公开与私有仓库）。 */
export function createGithubZipUpdater(input: {
  readonly target: GithubZipFeedTarget;
  readonly currentVersion: string;
  readonly runtimeInfo: DesktopRuntimeInfo;
  readonly baseDir: string;
  readonly resourcesPath: string;
  readonly logDir: string;
}): GithubZipUpdaterController {
  const targetArch = targetArchForMac(input.runtimeInfo);
  const updatesRootDir = NodePath.join(input.baseDir, "updates");

  const check: GithubZipUpdaterController["check"] = Effect.fn("GithubZipUpdater.check")(
    function* ({ channel, allowDowngrade }) {
      return yield* Effect.tryPromise({
        try: () =>
          fetchGithubReleasesForCheck({
            target: input.target,
            currentVersion: input.currentVersion,
            baseDir: input.baseDir,
            channel,
            targetArch,
            allowDowngrade,
          }),
        catch: (cause) =>
          new GithubZipUpdateError({
            operation: "check",
            detail: `Failed to check GitHub releases for ${input.target.owner}/${input.target.repo}.`,
            cause,
          }),
      });
    },
  );

  const download: GithubZipUpdaterController["download"] = Effect.fn("GithubZipUpdater.download")(
    function* ({ candidate, onProgress }) {
      return yield* Effect.tryPromise({
        try: () =>
          downloadAndExtractGithubAsset({
            currentVersion: input.currentVersion,
            baseDir: input.baseDir,
            updatesRootDir,
            candidate,
            onProgress,
          }),
        catch: (cause) =>
          new GithubZipUpdateError({
            operation: "download",
            detail: `Failed to download or extract update ${candidate.version}.`,
            cause,
          }),
      });
    },
  );

  const install: GithubZipUpdaterController["install"] = Effect.fn("GithubZipUpdater.install")(
    function* (downloaded) {
      const backupTimestampMs = yield* Clock.currentTimeMillis;
      yield* Effect.tryPromise({
        try: () =>
          spawnMacReplaceHelper({
            updatesRootDir,
            resourcesPath: input.resourcesPath,
            logDir: input.logDir,
            downloaded,
            backupTimestampMs,
          }),
        catch: (cause) =>
          new GithubZipUpdateError({
            operation: "install",
            detail: `Failed to launch macOS update installer for ${downloaded.version}.`,
            cause,
          }),
      });
      yield* Effect.forkDetach(
        Effect.sleep("150 millis").pipe(Effect.andThen(Effect.sync(() => process.exit(0)))),
      );
    },
  );

  return { check, download, install };
}
