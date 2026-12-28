#!/usr/bin/env python3
"""plan 123 守卫的 ABAB 变异验证：变异 ⇒ 必须转红；还原 ⇒ 必须转绿。"""
import pathlib, shutil, subprocess, sys, tempfile

ROOT = pathlib.Path('/Users/devuser/Documents/projects/Hub/clawdao/packages/web')
TEST = 'src/features/feedback/__tests__/plan123DiscoverUi.test.tsx'

MUTATIONS = [
    # (名称, 文件, [(旧, 新), ...], 期望转红的用例关键字)
    ('M1 orgId 读回 orgEditor', 'src/features/feedback/components/FeedbackSegment.tsx',
     [("const current = state?.org?.currentOrg?.id;", "const current = state?.orgEditor?.currentOrgId;")], 'G33'),
    ('M2 403 又映射成未登录', 'src/services/issues/issueClient.ts',
     [("""  if (result.status === 403) {
    const denied = (result.json as Envelope<T> | null) ?? null;
    throw new Error(
      denied?.msg ||
        denied?.message ||
        '已登录，但没有权限做这件事（服务端没给具体原因）',
    );
  }""", "  if (result.status === 403) throw new IssueAuthRequiredError();")], 'G34'),
    ('M3 右栏又默认展开', 'src/apps/project/components/DiscoverTab.tsx',
     [("const [panelOpen, setPanelOpen] = useState(false);", "const [panelOpen, setPanelOpen] = useState(true);")], 'G35'),
    ('M4 门③ 又耦合门②', 'src/features/feedback/issueGates.ts',
     [("  if (issue.mine === false) return { verdict: 'no', reason: '需先认领这条才能托管' };",
       "  if (issue.claimable === false) return { verdict: 'no', reason: '不可托管 · ClawDao 不接此类' };")], 'G36'),
    ('M5 状态又挤回一行', 'src/features/feedback/components/FeedbackSidePanel.tsx',
     [('<span className="text-[11px] text-claude-textTertiary shrink-0">服务端状态</span>',
       '<span className="text-[11px] text-claude-textTertiary shrink-0">状态</span>')], 'G37'),
    ('M6 不写交接稿', 'src/features/feedback/openInBoss.ts',
     [("  if (!writeHandoff(text)) {", "  if (false && !writeHandoff(text)) {")], 'G38'),
    ('M7 恢复 ScopeNote 文件', 'src/features/feedback/components/ScopeNote.tsx',
     [('__SCOPENOTE_STUB__', 'export const ScopeNote = () => null;')], 'G39'),
    ('M8 说明段落又独立挂回', 'src/features/feedback/components/FeedbackSegment.tsx',
     [("""              <SecondaryButton onClick={() => void loadList()} testId="feedback-refresh">""",
       """              <p data-testid="feedback-claim-vs-poll-note">你自己想处理某一条，就点那一行右侧的「认领」。</p>
              <SecondaryButton onClick={() => void loadList()} testId="feedback-refresh">""")], 'G40'),
    ('M9 页签改回旧名', 'src/features/feedback/components/FeedbackSegment.tsx',
     [("{ value: 'all', label: '全部反馈' },", "{ value: 'all', label: 'ddn-hub 全部 issues' },"),
      ("{ value: 'mine', label: '我的反馈' },", "{ value: 'mine', label: '我的私有 issue' },")], 'G41'),
    ('M10 按钮文案改回认领', 'src/features/feedback/components/IdeasSegment.tsx',
     [("                            我来实现\n", "                            认领\n")], 'G42'),
]


def run_tests() -> tuple[int, str]:
    proc = subprocess.run(
        ['npx', 'vitest', 'run', '--globals', TEST],
        cwd=ROOT, capture_output=True, text=True, timeout=600,
    )
    return proc.returncode, proc.stdout + proc.stderr


def main() -> int:
    failures = []
    for name, rel, patches, expect in MUTATIONS:
        path = ROOT / rel
        backup = None
        if '__SCOPENOTE_STUB__' in patches[0][0]:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(patches[0][1], encoding='utf-8')
        else:
            backup = tempfile.mktemp(suffix='.bak')
            shutil.copy2(path, backup)
            text = path.read_text(encoding='utf-8')
            for old, new in patches:
                if old not in text:
                    failures.append(f'{name}: 补丁锚点没找到 ⇒ 变异没生效')
                    text = None
                    break
                text = text.replace(old, new, 1)
            if text is None:
                continue
            path.write_text(text, encoding='utf-8')

        code, out = run_tests()
        red = code != 0
        # 还原
        if backup:
            shutil.copy2(backup, path)
            pathlib.Path(backup).unlink(missing_ok=True)
        else:
            path.unlink(missing_ok=True)
        code2, out2 = run_tests()
        green = code2 == 0

        status = '✅' if (red and green) else '❌'
        print(f'{status} {name}: 变异后 {"转红" if red else "仍绿 ❌"} / 还原后 {"转绿" if green else "仍红 ❌"}')
        if not red:
            failures.append(f'{name}: 变异后**没转红** ⇒ 守卫抓不住这个回归')
            for line in out.splitlines():
                if 'FAIL' in line or 'AssertionError' in line:
                    print('    ', line.strip()[:160])
        if not green:
            failures.append(f'{name}: 还原后**仍红** ⇒ 变异没还原干净')
    print()
    if failures:
        print('ABAB 失败：')
        for f in failures:
            print(' -', f)
        return 1
    print('ABAB 全部通过（10/10）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
