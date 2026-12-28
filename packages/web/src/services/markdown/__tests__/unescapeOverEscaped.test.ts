import {
  countMarkdownEscapes,
  isOverEscapedMarkdown,
  repairOverEscapedMarkdown,
  unescapeMarkdown,
} from '../unescapeOverEscaped';

describe('unescapeOverEscaped', () => {
  it('counts backslash-escaped markdown punctuation', () => {
    expect(countMarkdownEscapes('\\# title \\*\\*bold\\*\\*')).toBe(5);
    expect(countMarkdownEscapes('plain text with no escapes')).toBe(0);
  });

  it('detects single-line documents that were over-escaped', () => {
    // The real-world corruption: every special char escaped, newlines collapsed.
    const corrupted = '\\# Title > quote \\*\\*bold\\*\\* \\`code\\`';
    expect(isOverEscapedMarkdown(corrupted)).toBe(true);
  });

  it('detects multi-line documents with heavy escaping', () => {
    const corrupted = '\\# Title\n\n\\*\\*bold\\*\\*\n\n\\!\\[alt](img.png)';
    expect(isOverEscapedMarkdown(corrupted)).toBe(true);
  });

  it('leaves clean markdown alone', () => {
    const clean = '# Title\n\n**bold** text\n\n![alt](img.png)';
    expect(isOverEscapedMarkdown(clean)).toBe(false);
  });

  it('leaves a few intentional escapes alone', () => {
    // One or two deliberate escapes should never trigger the heuristic.
    const intentional = 'Use \\*asterisks\\* literally.\n\nSecond line.';
    expect(isOverEscapedMarkdown(intentional)).toBe(false);
  });

  it('unescapes markdown punctuation back to plain syntax', () => {
    const input = '\\# ClawDao \\*\\*安装指南\\*\\*：3 种方式 \\`code\\` \\!\\[alt](img.png)';
    expect(unescapeMarkdown(input)).toBe('# ClawDao **安装指南**：3 种方式 `code` ![alt](img.png)');
  });

  it('unescape is idempotent for clean markdown', () => {
    const clean = '# Title\n\n**bold** and ![alt](img.png)';
    expect(unescapeMarkdown(clean)).toBe(clean);
  });

  it('collapses double backslash to a single backslash', () => {
    expect(unescapeMarkdown('C:\\\\Users\\\\devuser')).toBe('C:\\Users\\devuser');
  });

  it('repairs a single-line over-escaped document with structure', () => {
    // Worst-case corruption: escaped special chars + all newlines collapsed.
    const corrupted =
      '\\# ClawDao 安装指南 > 引用正文 \\*\\*加粗\\*\\* 如下： | # | 名称 | |---|---| | 1 | 应用 | --- ## 方式 1：市场安装 - 步骤 1：打开市场 - 步骤 2：点击安装';
    const repaired = repairOverEscapedMarkdown(corrupted);

    expect(repaired).toBe(
      '# ClawDao 安装指南\n\n> 引用正文 **加粗** 如下：\n' +
        '| # | 名称 |\n|---|---|\n| 1 | 应用 |\n\n---\n\n' +
        '## 方式 1：市场安装\n- 步骤 1：打开市场\n- 步骤 2：点击安装',
    );
  });

  it('leaves normal multi-line markdown untouched', () => {
    const clean = '# 标题\n\n正文 **加粗**\n\n| a | b |\n|---|---|\n| 1 | 2 |';
    expect(repairOverEscapedMarkdown(clean)).toBe(clean);
  });

  it('unescapes but does not restructure when newlines already exist', () => {
    const overEscapedWithNewlines = '\\# 标题\n\n\\*\\*加粗\\*\\* 正文';
    expect(repairOverEscapedMarkdown(overEscapedWithNewlines)).toBe('# 标题\n\n**加粗** 正文');
  });

  it('restructures a single-line document whose newlines collapsed but has no escapes', () => {
    // After the editor already stripped backslash escapes, the file on disk
    // can still be a single line — headings/tables render as one paragraph.
    const collapsed =
      '# ClawDao 安装指南 > 引用正文 如下： | # | 名称 | |---|---| | 1 | 应用 | --- ## 方式 1：市场安装 - 步骤 1：打开市场 - 步骤 2：点击安装';
    const repaired = repairOverEscapedMarkdown(collapsed);

    expect(repaired).toBe(
      '# ClawDao 安装指南\n\n> 引用正文 如下：\n' +
        '| # | 名称 |\n|---|---|\n| 1 | 应用 |\n\n---\n\n' +
        '## 方式 1：市场安装\n- 步骤 1：打开市场\n- 步骤 2：点击安装',
    );
  });

  it('leaves short or plain single-line text alone', () => {
    expect(repairOverEscapedMarkdown('一个普通短句')).toBe('一个普通短句');
    expect(repairOverEscapedMarkdown('Hello world with a single [link](https://x.com) here.')).toBe(
      'Hello world with a single [link](https://x.com) here.',
    );
  });
});
