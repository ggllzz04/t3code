import { describe, expect, it } from "vite-plus/test";

import {
  buildMacReplaceScript,
  resolveMacAppBundlePath,
  resolveUnsignedMacGithubFeed,
  selectMatchingGithubRelease,
  type GithubReleaseRecord,
} from "./GithubZipUpdater.ts";

describe("resolveUnsignedMacGithubFeed", () => {
  it("个人 Fork 的 macOS 打包版自动启用，官方 pingdotgg 保持默认原生更新器", () => {
    expect(
      resolveUnsignedMacGithubFeed({
        platform: "darwin",
        isPackaged: true,
        isDevelopment: false,
        mockUpdates: false,
        policyFeedUrl: undefined,
        appUpdateYml: { provider: "github", owner: "ggllzz04", repo: "t3code" },
      }),
    ).toEqual({ owner: "ggllzz04", repo: "t3code" });

    expect(
      resolveUnsignedMacGithubFeed({
        platform: "darwin",
        isPackaged: true,
        isDevelopment: false,
        mockUpdates: false,
        policyFeedUrl: undefined,
        appUpdateYml: { provider: "github", owner: "pingdotgg", repo: "t3code" },
      }),
    ).toBeNull();
  });

  it("非 macOS 或未打包开发模式不启用", () => {
    expect(
      resolveUnsignedMacGithubFeed({
        platform: "linux",
        isPackaged: true,
        isDevelopment: false,
        mockUpdates: false,
        policyFeedUrl: undefined,
        appUpdateYml: { provider: "github", owner: "ggllzz04", repo: "t3code" },
      }),
    ).toBeNull();
  });
});

describe("selectMatchingGithubRelease", () => {
  const releases: readonly GithubReleaseRecord[] = [
    {
      tag_name: "v0.1.14-nightly.20261202.12",
      name: "Nightly 12",
      body: "nightly notes",
      prerelease: true,
      published_at: "2026-12-02T12:00:00Z",
      assets: [
        {
          id: 101,
          name: "t3-0.1.14-nightly.20261202.12-win32-arm64.zip",
          size: 100,
          browser_download_url: "https://example.com/win.zip",
          url: "https://api.github.com/assets/101",
        },
        {
          id: 102,
          name: "T3-Code-0.1.14-nightly.20261202.12-arm64.zip",
          size: 260_000_000,
          browser_download_url: "https://example.com/mac-arm64.zip",
          url: "https://api.github.com/assets/102",
        },
      ],
    },
    {
      tag_name: "v0.1.15",
      name: "Stable 0.1.15",
      body: "stable notes",
      prerelease: false,
      published_at: "2026-12-02T14:00:00Z",
      assets: [
        {
          id: 201,
          name: "T3-Code-0.1.15-arm64.zip",
          size: 262_000_000,
          browser_download_url: "https://example.com/stable-arm64.zip",
          url: "https://api.github.com/assets/201",
        },
      ],
    },
  ];

  it("按通道筛选并精准匹配 macOS arm64 zip 资产（忽略 win32 zip）", () => {
    const nightly = selectMatchingGithubRelease(releases, {
      currentVersion: "0.1.14-nightly.20261202.10",
      channel: "nightly",
      targetArch: "arm64",
      allowDowngrade: false,
    });
    expect(nightly?.version).toBe("0.1.14-nightly.20261202.12");
    expect(nightly?.assetName).toBe("T3-Code-0.1.14-nightly.20261202.12-arm64.zip");

    const stable = selectMatchingGithubRelease(releases, {
      currentVersion: "0.1.14",
      channel: "latest",
      targetArch: "arm64",
      allowDowngrade: false,
    });
    expect(stable?.version).toBe("0.1.15");
    expect(stable?.assetId).toBe(201);
  });

  it("已是最新版本且不允许降级时返回 null", () => {
    expect(
      selectMatchingGithubRelease(releases, {
        currentVersion: "0.1.15",
        channel: "latest",
        targetArch: "arm64",
        allowDowngrade: false,
      }),
    ).toBeNull();
  });
});

describe("resolveMacAppBundlePath & buildMacReplaceScript", () => {
  it("从 resourcesPath 向上提取 .app 路径", () => {
    expect(resolveMacAppBundlePath("/Applications/T3 Code (Beta).app/Contents/Resources")).toBe(
      "/Applications/T3 Code (Beta).app",
    );
    expect(resolveMacAppBundlePath("/tmp/not-an-app/Resources")).toBeNull();
  });

  it("生成包含回滚与清除 quarantine 逻辑的安全脚本", () => {
    const script = buildMacReplaceScript({
      pid: 4242,
      appBundlePath: "/Applications/T3 Code (Beta).app",
      stagedAppPath: "/tmp/stage/T3 Code (Beta).app",
      backupPath: "/Applications/T3 Code (Beta).app.backup-1",
      cleanupDir: "/tmp/stage",
      logPath: "/tmp/updater.log",
    });
    expect(script).toContain("PID=4242");
    expect(script).toContain("xattr -dr com.apple.quarantine");
    expect(script).toContain("open -n");
    expect(script).toContain("rolling back");
  });
});
