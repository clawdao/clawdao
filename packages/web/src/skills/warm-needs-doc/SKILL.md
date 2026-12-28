---
name: clawdao/skills@warm-needs-doc
description: 通用温暖叙事文撰写 SKILL。三层架构：(L1) 通用骨架与反 jargon 对照表 / (L2) 品牌配置（默认 + 亿检链）/ (L3) 场景模板（需求文档 / 游戏策划 / 创业点子 / 旅行规划 / 课程设计）。任何人都可以从一个模糊的想法出发，按统一骨架写一份 1200-1800 字、温暖、克制、可行动的叙事文章。当用户说"帮我写一份需求文档 / 把想法变成文字 / 创意文案 / 温暖版 PRD / 我想做一款游戏 / 创业故事 / 旅行攻略 / 课程介绍"时使用。
category: writing
metadata:
  author: ClawDao
  version: "1.0.0"
---

# warm-needs-doc · 通用温暖叙事文撰写 SKILL

> **核心理念**：好故事不是给专家看的，是给"愿意和你一起做这件事"的人看的。

---

## 1. 三层架构（与品牌/场景解耦）

```
warm-needs-doc/
├── SKILL.md              ← 本文件（路由表）
├── common/               ← L1 通用（与品牌/场景无关）
│   ├── spec.md           ← 七段式骨架 + 通用铁律
│   ├── checklist.md      ← 通用自检（需注入 L2 变量）
│   ├── anti-jargon.md    ← 反 jargon 对照表
│   └── anti-patterns.md  ← 反模式清单（看到即重写）
├── brands/               ← L2 品牌配置（每个项目一份）
│   ├── default.yaml      ← 默认 base
│   └── yijianchain.yaml  ← 亿检链（覆盖默认）
└── templates/            ← L3 场景模板
    ├── requirements.md   ← 需求文档
    ├── game-design.md    ← 游戏策划
    ├── startup-idea.md   ← 创业点子
    ├── travel-plan.md    ← 旅行规划
    └── lesson-design.md  ← 课程设计
```

> **新增品牌**：复制 `brands/default.yaml` 为 `brands/<your-brand>.yaml`，只覆盖需要改的字段。
>
> **新增场景**：复制 `templates/requirements.md` 为 `templates/<new-scene>.md`，重写段标题映射 + prompt 关键词 + 自检替换。

---

## 2. 使用场景（什么时候调用我）

满足以下任一条件即可调用：

- **需求场景**："我想做 XX，帮我写一份需求文档 / PRD"
- **游戏场景**："我想做一款游戏 / 帮我写一份游戏策划"
- **创业场景**："我有个创业点子 / 帮我写一份 BP"
- **旅行场景**："我想做一条小众路线 / 帮我写一份旅行策划"
- **课程场景**："我想开一门课 / 帮我写一份课程介绍"
- **通用**："把想法变成温暖又清楚的故事"

> 不适用：纯技术 spec、合规文档、合同条款。

---

## 3. 我会做什么（按场景）

按七段式骨架 + L2 品牌配置 + L3 场景模板，输出 1200-1800 字的温暖叙事文。

### 3.1 通用骨架（适用所有场景）

```
# {{brand.serial.prefix}} {{brand.serial.width-padded}}: <一句话标题，≤32 字>
## 一、{{segment_1_title}}        ← 故事开头（场景共鸣，200-350 字）
## 二、{{segment_2_title}}        ← 主诉求 + 3-4 条期望（150-250 字）
## 三、{{segment_3_title}}        ← 核心内容（3-5 条，300-500 字）
## 四、{{segment_4_title}}        ← 目标用户（4-6 类画像，200-350 字）
## 五、{{segment_5_title}}        ← 价值（200-350 字）
## 六、{{segment_6_title}}        ← 参与机制（200-300 字）
## 七、{{segment_7_title}}        ← 收尾金句 + 品牌口号（80-150 字）

---

> {{brand.cta.text}}
```

### 3.2 场景段标题对照速查

| L1 默认 | 需求 | 游戏 | 创业 | 旅行 | 课程 |
|---------|------|------|------|------|------|
| 故事开头 | 那个被闹钟叫醒的早晨 | 我做了一个奇怪的梦 | 那个被投资人挂断电话的晚上 | 飞机延误的那个下午 | 第一次站上讲台 |
| 主诉求 | 我想要的 | 我想做一款游戏 | 我想做点什么 | 我想带你去一个地方 | 我想开一门课 |
| 核心内容 | 它能做什么 | 它的世界长什么样 | 它解决什么问题 | 它长什么样 | 学生会学到什么 |
| 目标用户 | 谁会爱上它 | 谁会想玩 | 谁会买单 | 谁会想去 | 谁适合学 |
| 价值 | 还能带来什么 | 还想带来什么 | 还有什么意义 | 还想带去什么 | 还能改变什么 |
| 参与 | 想参与吗 | 想加入试玩吗 | 想加入吗 | 想一起吗 | 想报名吗 |
| 收尾 | 写在最后 | 写在最后 | 写在最后 | 写在最后 | 写在最后 |

---

## 4. 调用流程（5 步）

### Step 0 · 澄清意图（**用户只给了一个模糊想法时必做**）

用户往往只会丢来一句话（"帮我写篇需求文章" + 一个念头）。**不要立刻动笔**，
先用一轮问答把下面这几项问清楚 —— 一次最多问 3 个，其余能从上下文推断的就自己补：

| 要问的 | 例子（问法要人话，不要用术语） |
|--------|---------------------------|
| **目标用户** | "这个东西主要给谁用？能举个具体的人吗？" |
| **最想解决什么** | "你现在最难受的是哪一件事？" |
| **它长什么样 / 叫什么** | "暂时怎么称呼它？" |
| **要不要带品牌** | "要不要带上亿检链的名字和口号？" |

- 用户明确说"别问了直接写" → 跳过本步，缺失项自己合理补齐，并在文末标注假设。
- 用户答完 → 一次性写完整篇，**不要挤牙膏式地边写边问**。

### Step 1 · 选定 L2 品牌配置

- 用 `brands/default.yaml`（无品牌，纯匿名）
- 或 `brands/yijianchain.yaml`（亿检链）
- 或自建 `brands/<your-brand>.yaml`

### Step 2 · 选定 L3 场景模板

从 `templates/` 选择对应场景，读取：
- 段标题映射
- Prompt 模板（注入 L2 变量）
- 自检关键词替换表

### Step 3 · 加载通用骨架

读取 `common/spec.md` 七段式骨架 + `common/anti-jargon.md` 反 jargon 表 + `common/anti-patterns.md` 反模式清单。

### Step 4 · 写入与自检

- 输出文件：默认写到**当前工作区**的 `docs/brainstorms/<topic>-needs.md`；用户指定路径时以用户为准。直接贴在对话里回答时跳过落盘。
- 跑 `common/checklist.md` 自检 8 项（需代入 L2 变量）+ `common/anti-patterns.md` 反模式过一遍
- 通过则回显：路径 + 字数 + 自检结果 + 品牌 + 场景

---

## 5. 通用铁律（违反即重写）

1. **第一人称"我"贯穿全文**
2. **零技术化 / 反 jargon**（见 `common/anti-jargon.md`）
3. **零反模式**（见 `common/anti-patterns.md`，看到即重写）
4. **第六段参与机制必有三档**
5. **收尾必有 L2 品牌口号**
6. **末尾必有 L2 CTA 话术**
7. **长度 1200-1800 字**
8. **不嵌入任何图片**
9. **多篇发布标题前缀沿用 L2 `serial.prefix`**

---

## 6. 路由表

| 用户场景关键词 | 加载模板 |
|----------------|---------|
| "需求文档 / PRD / 创意 / 想法" | `templates/requirements.md` |
| "游戏 / 角色 / 玩法 / 副本" | `templates/game-design.md` |
| "创业 / BP / 融资 / 投资人" | `templates/startup-idea.md` |
| "旅行 / 路线 / 行程 / 攻略" | `templates/travel-plan.md` |
| "课程 / 训练营 / 学员 / 教学" | `templates/lesson-design.md` |

| 用户品牌关键词 | 加载配置 |
|----------------|---------|
| "亿检链 / 知人者智" | `brands/yijianchain.yaml` |
| 其他 / 未指定 | `brands/default.yaml` |

---

## 7. 参考资料

- 通用规范：[common/spec.md](./common/spec.md)
- 自检清单：[common/checklist.md](./common/checklist.md)
- 反 jargon：[common/anti-jargon.md](./common/anti-jargon.md)
- 反模式：[common/anti-patterns.md](./common/anti-patterns.md)
- 默认品牌：[brands/default.yaml](./brands/default.yaml)
- 亿检链品牌：[brands/yijianchain.yaml](./brands/yijianchain.yaml)
- 场景模板：[templates/](./templates/)

---

## 8. 与「亿检链四阶段闭环」的关系（保留旧文档）

本 SKILL 输出的是 **阶段 1 · 需求** 的「温暖版读者面」。

> ⚠️ 下文提到的 `requirement-brief-spec.md`（技术版工程面规范）属于来源仓库
> `clawdao-wechat-agent`，**不在本仓库内**。在这里只当背景阅读，缺失时直接跳过本节。

| 文档 | 受众 | 目的 |
|------|------|------|
| `*-needs.md`（本 SKILL 输出） | 普通读者 / 共建者 | 吸引关注、获得投票 / 参与 |
| `*-requirements.md`（技术版） | 工程师 / 业务 owner | 验收门、AI 开发映射 |

**最佳实践**：先用本 SKILL 写 `*-needs.md` 拿参与，达到门槛后，再走 `requirement-brief-spec.md` 写 `*-requirements.md`，进入阶段 3 开发。