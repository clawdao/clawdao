#!/usr/bin/env python3
"""plan 124 · ABAB 变异验证（可重跑：python3 packages/web/scripts/plan124-abab.py）。

每个变异 = 把本轮修复**改坏** ⇒ 对应守卫必须转红 ⇒ 还原 ⇒ 必须转绿。
判据是 vitest 的**退出码**（不是 grep "N fail" —— 那会匹配 "0 fail" 造成假阳性）。
"""
import subprocess, shutil, os, sys

import os as _os
WEB = _os.path.dirname(_os.path.dirname(_os.path.abspath(__file__)))
os.chdir(WEB)

MODAL = 'src/features/task-center/CreateTaskModal.tsx'
FIELD = 'src/components/common/MarkdownField.tsx'
TREE = 'src/components/FileManager/DirectoryTree.tsx'

TASK_GUARD = 'src/features/task-center/__tests__/plan124Guards.test.tsx'
TREE_GUARD = 'src/components/FileManager/__tests__/plan124TreeIndent.test.tsx'


def read(p):
    with open(p, encoding='utf-8') as f:
        return f.read()


def write(p, s):
    with open(p, 'w', encoding='utf-8') as f:
        f.write(s)


def m43(s):
    """把「任务内容」整块挪回表单末尾。"""
    start = s.index('          {/* 2. 任务内容')
    end = s.index('          {/* 3. 执行方式 */}')
    block = s[start:end]
    s = s[:start] + s[end:]
    return s.replace('        </form>', block + '        </form>')


def m44(s):
    """把 MarkdownField 换回裸 textarea。"""
    i = s.index('            <MarkdownField')
    j = s.index('/>', i) + 2
    return s[:i] + (
        '            <textarea value={content} onChange={(e) => setContent(e.target.value)}\n'
        '              placeholder="描述任务内容或 Prompt..." rows={3} />'
    ) + s[j:]


def m45(s):
    """删掉右下角拖拽把手。"""
    i = s.index('        {/* 右下角拖拽把手')
    j = s.index('      </div>\n    </div>\n  );', i)
    return s[:i] + s[j:]


def m45b(s):
    """删掉三态模式按钮（MODE_OPTIONS 渲染块）。"""
    i = s.index('        {MODE_OPTIONS.map(')
    j = s.index('        ))}', i) + len('        ))}')
    return s[:i] + s[j:]


def m46(s):
    """把懒加载改回静态 import（G46「懒加载」那条转红）。"""
    return s.replace(
        "const RichEditor = React.lazy(() => import('../RichEditor'));",
        "import RichEditor from '../RichEditor';",
    )


def m46b(s):
    """自己引入第二套 markdown 渲染（marked）。"""
    return s.replace(
        "import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';",
        "import React, { Suspense, useCallback, useRef, useState } from 'react';\n"
        "import { marked } from 'marked';",
    )


def m47(s):
    """拖拽不再改高度。"""
    return s.replace(
        'setHeight(clamp(start.startHeight + deltaY, min, cap));',
        'setHeight(start.startHeight);',
    )


def m47b(s):
    """把 window 级拖拽改回 setPointerCapture（真机实测不生效的那条）。"""
    return s.replace(
        "window.addEventListener('pointermove', onMove);",
        "try { (e as any).currentTarget.setPointerCapture((e as any).pointerId); } catch {}",
    )


def m48(s):
    """拖拽不再带动弹窗宽度。"""
    return s.replace(
        'setCardWidth(clampCardWidth(cardWidthAtDragStart.current + delta.deltaX));',
        'setCardWidth(clampCardWidth(cardWidthAtDragStart.current));',
    )


def m49(s):
    """把勾选框加回文件树。"""
    s = s.replace(
        "import { useDragToMove } from './useDragToMove';",
        "import { useDragToMove } from './useDragToMove';\n"
        "import { SelectionCheckbox } from './SelectionCheckbox';",
    )
    anchor = '      <span className="mr-1 shrink-0">{getFileIcon(entry)}</span>'
    return s.replace(anchor,
        '      <span className="w-4 shrink-0 flex items-center justify-center">\n'
        '        <SelectionCheckbox checked={isSelected} label={`选择 ${entry.name}`} onChange={() => onSelect(entry)} />\n'
        '      </span>\n' + anchor)


def m50(s):
    """文件不再比同层文件夹更靠右。"""
    return s.replace('const INDENT_FILE_EXTRA = 32;', 'const INDENT_FILE_EXTRA = 0;')


def m51(s):
    """每层缩进退回到 4px（层级不明显）。"""
    return s.replace('const INDENT_STEP = 20;', 'const INDENT_STEP = 4;')


MUTATIONS = [
    ('M43', '内容字段挪回表单末尾', MODAL, m43, TASK_GUARD),
    ('M44', 'MarkdownField 换回裸 textarea', MODAL, m44, TASK_GUARD),
    ('M45', '删掉右下角拖拽把手', FIELD, m45, TASK_GUARD),
    ('M45b', '删掉三态模式按钮', FIELD, m45b, TASK_GUARD),
    ('M46', 'RichEditor 改回静态 import', FIELD, m46, TASK_GUARD),
    ('M46b', '自己引入 marked（第二套渲染）', FIELD, m46b, TASK_GUARD),
    ('M47', '拖拽不再改编辑器高度', FIELD, m47, TASK_GUARD),
    ('M47b', '拖拽改回 setPointerCapture（真机实测无效）', FIELD, m47b, TASK_GUARD),
    ('M48', '拖拽不再带动弹窗宽度', MODAL, m48, TASK_GUARD),
    ('M49', '把勾选框加回文件树', TREE, m49, TREE_GUARD),
    ('M50', '文件不再比同层文件夹更靠右', TREE, m50, TREE_GUARD),
    ('M51', '每层缩进退回到 4px', TREE, m51, TREE_GUARD),
]


def run(test_file):
    r = subprocess.run(
        ['yarn', 'vitest', 'run', '--globals', test_file],
        capture_output=True, text=True,
    )
    return r.returncode, r.stdout + r.stderr


def main():
    results = []
    for mid, desc, target, fn, guard in MUTATIONS:
        orig = read(target)
        bak = orig + '.ababbak'
        write(target, orig)
        try:
            mutated = fn(orig)
            if mutated == orig:
                results.append((mid, desc, 'MUT-NOT-APPLIED', '❌ 变异没生效（量具有效性问题）'))
                continue
            write(target, mutated)
            code, out = run(guard)
            red = (code != 0)
            # 还原
            write(target, orig)
            code2, out2 = run(guard)
            green = (code2 == 0)
            results.append((mid, desc, ('RED ✅' if red else 'RED ❌(没抓住)'),
                            ('GREEN ✅' if green else 'GREEN ❌(还原后仍红)')))
            if not red:
                tail = '\n'.join([l for l in out.splitlines() if 'Tests' in l or 'failed' in l][-3:])
                print(f'--- {mid} 输出 ---\n{tail}\n')
            if not green:
                tail = '\n'.join([l for l in out2.splitlines() if 'Tests' in l or 'failed' in l][-3:])
                print(f'--- {mid} 还原输出 ---\n{tail}\n')
        finally:
            write(target, orig)
            if os.path.exists(bak):
                os.remove(bak)

    print('\n===== ABAB 变异验证结果 =====')
    ok = True
    for mid, desc, r1, r2 in results:
        good = r1.startswith('RED ✅') and r2.startswith('GREEN ✅')
        ok = ok and good
        print(f'{mid:6} {desc:32} 变异后: {r1:16} 还原后: {r2}')
    print('===== 结论:', '全部通过 ✅' if ok else '有未通过项 ❌', '=====')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
