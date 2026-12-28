import { describe, it, expect, afterEach } from 'vitest'
import path from 'node:path'
import {
  resolveDdnHubRoot,
  probeDdnHubFile,
  crossRepoSkipRequested,
  crossRepoUnavailable,
  CROSS_REPO_SKIP_ENV,
} from '../ddnHubRoot'

/**
 * plan 065 Δ291 —— 跨仓定位器的**级数**与**豁免语义**。
 *
 * ⭐⭐ 本文件的存在理由是一句被本仓坑过两次的话：「上溯**几级**到兄弟仓」。
 *   两次错法不同级数（`crossRepoErrorCodeAnchor` 五级、`crossRepoMessageContract` 三级），
 *   而**症状完全同形** —— 都表现为「扫不到对端 ⇒ 静默通过 / skip」，
 *   读的人会把「跨仓契约已核对」当真。
 *
 *   ⇒ 级数不该由注释保命，**该由一条会红的断言钉住**。
 *   这也是把「四份各写一遍的解析」收敛成一个共享件的**直接收益**：
 *   从此要改的只有一个地方，而这个地方有测试。
 */

const CLIENT_ROOT = path.resolve('/tmp/fake-clawdao/apps/desktop')
/** 一个**确定不存在**的目录。用常量而不是到处写字面量，避免各处写法不一。 */
const NOT_A_REPO = '/tmp/d291-definitely-not-a-repo'

describe('Δ291 跨仓定位器', () => {
  const savedRoot = process.env.DDN_HUB_ROOT
  const savedSkip = process.env[CROSS_REPO_SKIP_ENV]

  afterEach(() => {
    if (savedRoot === undefined) delete process.env.DDN_HUB_ROOT
    else process.env.DDN_HUB_ROOT = savedRoot
    if (savedSkip === undefined) delete process.env[CROSS_REPO_SKIP_ENV]
    else process.env[CROSS_REPO_SKIP_ENV] = savedSkip
  })

  it('① ⭐ 上溯**三级**：desktop → apps → 仓根 → 仓根的父目录（ddn-hub 与 clawdao 同级）', () => {
    delete process.env.DDN_HUB_ROOT
    // 用真实的仓根结构推一遍，避免「手推的级数」又成为下一个错误来源。
    const expected = path.resolve('/tmp/fake-clawdao', '..', 'ddn-hub')
    expect(resolveDdnHubRoot(CLIENT_ROOT)).toBe(expected)
    // 反向对照：少一级会停在仓根（产物在 clawdao 里面，而 ddn-hub 是它的**兄弟**）
    const wrong = path.resolve(CLIENT_ROOT, '..', '..', 'ddn-hub')
    expect(resolveDdnHubRoot(CLIENT_ROOT)).not.toBe(wrong)
    expect(resolveDdnHubRoot(CLIENT_ROOT).startsWith(path.resolve('/tmp/fake-clawdao') + path.sep))
      .toBe(false)
  })

  it('② env 优先且支持相对路径（相对的是 cwd，这点必须写死而不是留给运气）', () => {
    process.env.DDN_HUB_ROOT = 'some/relative/dir'
    expect(resolveDdnHubRoot(CLIENT_ROOT))
      .toBe(path.resolve(process.cwd(), 'some/relative/dir'))
    // ⚠ 期望值必须自己再 resolve 一次，不能写死 '/abs/dir'：
    //   resolveDdnHubRoot 内部是 path.resolve(fromEnv)，而在 Windows 上
    //   path.resolve('/abs/dir') === 'C:\\abs\\dir'。写死 POSIX 字面量会让
    //   这条在 Windows 上恒红（2026-10-14 实测踩到）。
    process.env.DDN_HUB_ROOT = '/abs/dir'
    expect(resolveDdnHubRoot(CLIENT_ROOT)).toBe(path.resolve('/abs/dir'))
  })

  it('③ 豁免**只认 ' + CROSS_REPO_SKIP_ENV + '=1**（其它写法不算豁免）', () => {
    // ⚠️ 写成 `'true'` / `'0'` / `'yes'` 都**不算**豁免 ——
    //   豁免变量写错却照样放行，等于又开了一个不可见的 fail-open。
    for (const v of ['true', '0', 'yes', '', ' ']) {
      process.env[CROSS_REPO_SKIP_ENV] = v
      expect(crossRepoSkipRequested(), `=${JSON.stringify(v)} 不该被当成豁免`).toBe(false)
    }
    process.env[CROSS_REPO_SKIP_ENV] = '1'
    expect(crossRepoSkipRequested()).toBe(true)
  })

  it('④ 缺对端且**未**豁免 ⇒ 不得跳过（fail-closed：让用例照常红）', () => {
    delete process.env[CROSS_REPO_SKIP_ENV]
    process.env.DDN_HUB_ROOT = NOT_A_REPO
    expect(crossRepoUnavailable(CLIENT_ROOT, 'server/app')).toBe(false)
  })

  it('⑤ 缺对端**且**显式豁免 ⇒ 才跳过（进 skipped 计数，不静默通过）', () => {
    process.env[CROSS_REPO_SKIP_ENV] = '1'
    process.env.DDN_HUB_ROOT = NOT_A_REPO
    expect(crossRepoUnavailable(CLIENT_ROOT, 'server/app')).toBe(true)
  })

  it('⑥ 在场对照：对端存在 ⇒ **无论**有没有豁免都不跳过（豁免不能把真检查关掉）', () => {
    // 用本仓真实存在的东西当「对端」：把 DDN_HUB_ROOT 指到 clawdao 仓根，
    // 而 `package.json` 一定在。
    process.env.DDN_HUB_ROOT = path.resolve(__dirname, '../../../../..')
    for (const skip of [undefined, '1']) {
      if (skip === undefined) delete process.env[CROSS_REPO_SKIP_ENV]
      else process.env[CROSS_REPO_SKIP_ENV] = skip
      const probe = probeDdnHubFile(CLIENT_ROOT, 'package.json')
      expect(probe.available, `豁免=${String(skip)} 时不该把存在的文件判成不存在`).toBe(true)
      expect(crossRepoUnavailable(CLIENT_ROOT, 'package.json')).toBe(false)
    }
  })

  it('⑦ 缺失原因必须**说清怎么修**，且必须点明「本次没被检查」', () => {
    delete process.env[CROSS_REPO_SKIP_ENV]
    process.env.DDN_HUB_ROOT = NOT_A_REPO
    const probe = probeDdnHubFile(CLIENT_ROOT, 'server/app/whatever.js')
    expect(probe.available).toBe(false)
    // ⚠ 期望路径必须用 path.join 拼，不能写死 POSIX 的正斜杠串：
    //   probe.abs 是 path.join 的产物，Windows 上是反斜杠。
    //   （2026-10-14 实测：写死 '/tmp/.../whatever.js' ⇒ Windows 恒红）
    expect(probe.reason)
      .toContain(path.join(path.resolve(NOT_A_REPO), 'server/app/whatever.js'))
    expect(probe.reason).toContain('DDN_HUB_ROOT')
    expect(probe.reason).toContain(CROSS_REPO_SKIP_ENV)
    // ⭐ 关键那句：降级不是「没问题」，必须让读日志的人知道这一族**没跑**。
    expect(probe.reason).toContain('一条都没有被检查')
  })
})
