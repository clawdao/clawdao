# L4 · 文章级 frontmatter 覆盖规范

> **核心理念**：仓库级 L2 品牌配置是"默认值"，但**每篇文章可以独立覆盖**任何字段。
> 这样可以做到：
> - 不同小编轮流发文（顺道大叔 / 林知夏 / 安静姐姐）
> - 不同主题配不同口号（「知人者智」/「数据主权回归个人」/「少即是多」）
> - 同一品牌下保持人味，不变成一台 slogan 复读机

---

## 1. 覆盖规则（优先级）

```
L1 通用骨架  ← 永远最先
   ↓
L2 品牌配置  ← 仓库默认值（默认 yijianchain.yaml）
   ↓
L3 场景模板  ← 当前场景的段标题、prompt、自检关键词
   ↓
L4 frontmatter ← 单篇文章可覆盖 L2 的任何字段  ← 优先级最高
```

> **L4 字段如果存在，覆盖 L2 默认；不存在则用 L2 默认。**

---

## 2. 完整 frontmatter 模板

```markdown
---
date: YYYY-MM-DD                  # 必填
topic: <kebab-case-topic>         # 必填（文件命名标识）
template: <L3 模板名>             # 推荐：requirements / game-design / 等
brand: <L2 品牌名>                # 推荐：yijianchain / your-brand
serial: "<NNN>"                   # 必填：3 位编号
status: draft                     # draft / published

# === 以下字段均可选；不填则用 L2 默认 ===
slogan: "<覆盖 L2 brand.slogan>"      # 例："亿检链 · 少即是多"
motto: "<覆盖 L2 brand.motto>"        # 例："在安静的下午，写点什么"

author:                             # 覆盖 L2 author
  name: "<本篇作者署名>"              # 例："林知夏"
  signature: "<本篇收尾署名>"        # 例："——林知夏，写于上海初夏"

cta:                                # 覆盖 L2 cta
  text: "<本篇 CTA>"                # 例："扫码加入『亿检链读者群』"
  keyword: "<自检关键词>"            # 例："读者群"

participation:                      # 覆盖 L2 participation
  tier_1_label: "<本篇档 1>"         # 例："报名"
  tier_2_label: "<本篇档 2>"         # 例："首发优惠"
  tier_3_label: "<本篇档 3>"         # 例："共创课程"
---
```

---

## 3. 字段覆盖对照表

| L4 frontmatter 字段 | 覆盖 L2 字段 | 适用场景 |
|---------------------|--------------|----------|
| `slogan` | `brand.slogan` | 想要换一句口号 |
| `motto` | `brand.motto` | 临时小标语 |
| `author.name` | `author.name` | 换小编 |
| `author.signature` | `author.signature` | 换署名 / 换署名格式 |
| `cta.text` | `cta.text` | 换号召动作 |
| `cta.keyword` | `cta.keyword` | 自检关键词跟着换 |
| `participation.tier_*` | `participation.tier_*` | 投票 → 报名 / 早鸟优惠 |
| `template` | （决定用哪个 L3） | 文章用非默认场景 |
| `brand` | （决定用哪个 L2） | 文章用非默认品牌 |

---

## 4. 完整覆盖示例（游戏场景 + 换小编 + 换口号）

```markdown
---
date: 2026-10-15
topic: idea-game-feline-companion-needs
template: game-design              # 用 L3 游戏模板（不是默认的 requirements）
brand: yijianchain                 # 用 L2 亿检链品牌
serial: "002"
status: draft

# === 覆盖：换小编 + 换口号 ===
slogan: "亿检链 · 万物皆可长出来"     # 不用默认的"知人者智"
author:
  name: "林知夏"
  signature: "——林知夏，写于一个不加班的周五"
cta:
  text: "扫码加入『亿检链 · 数字陪伴』读者群，第一批试玩名额先到先得。"
  keyword: "数字陪伴"
participation:
  tier_1_label: "试玩报名"
  tier_1_min_votes: 300            # 游戏场景门槛可低一些
  tier_2_label: "内测资格"
  tier_2_reward: "永久出现在游戏感谢名单"
  tier_3_label: "以你命名的猫"
  tier_3_reward: "你家猫/你梦想的猫，会住进某个玩家的桌面"
---
```

---

## 5. 最小覆盖（仅改作者）

```markdown
---
date: 2026-10-16
topic: any-topic
serial: "003"
author:
  name: "安静姐姐"            # 只改作者，其他全部用 L2 默认
---
```

---

## 6. 自检命令调整

当使用 L4 覆盖时，`checklist.md` 中的命令要做变量替换：

```bash
# 默认场景
SLOGAN=$(yq '.brand.slogan' brands/yijianchain.yaml)

# L4 覆盖后，从文章 frontmatter 读
SLOGAN=$(grep -E "^slogan:" <article>.md | sed 's/slogan: //' | tr -d '"')
```

详见 `common/checklist.md` §2（变量注入）。

---

## 7. 与「亿检链四阶段闭环」的关系

- L2 = 仓库级品牌共识（PM/品牌团队维护）
- L4 = 单篇灵活性（小编/作者每次发文时填）
- L1 + L3 = 写作骨架与场景模板（与品牌无关）
- **不冲突**：L2 是默认值，L4 是覆盖项
- **审核**：每次发文时小编审 L4 frontmatter 5 分钟即可