# L1 · 通用自检清单（任何场景通用）

> 自检时需要把 L2 配置 中的 `brand_name` / `slogan` / `cta_text` / `serial_prefix`
> 注入到 grep 命令中。本文件给出通用模式。

---

## 必跑命令（需代入 L2 变量）

```bash
# 设变量（从 L2 品牌配置读出；下面仅是亿检链的示例，其他品牌请替换）
BRAND_NAME="<从 L2 brands/<your-brand>.yaml 的 brand.name 读出>"
SLOGAN="<从 L2 brands/<your-brand>.yaml 的 brand.slogan 读出>"
CTA_KEYWORD="<从 L2 brands/<your-brand>.yaml 的 cta.keyword 读出>"
SERIAL_PREFIX="<从 L2 brands/<your-brand>.yaml 的 serial.prefix 读出>"

FILE="<path-to-your-doc>.md"

# 1. 七段齐全
grep -E "^## (一、|二、|三、|四、|五、|六、|七、)" "$FILE" | wc -l
# 期望: 7

# 2. 全局无技术化禁忌词（应为空）
grep -nE "(端到端|pipeline|API|SDK|token|鉴权|fallback|降级|GEO|沙箱|灰度|转化漏斗|用户增长|商业模式|大模型|LLM)" "$FILE"
# 期望: 空

# 3. 第一人称 "我" 出现 ≥ 5 次
grep -c "我" "$FILE"
# 期望: ≥ 5

# 4. 收尾有品牌口号
grep -c "$SLOGAN" "$FILE"
# 期望: ≥ 1

# 5. 标题前缀有 "{{SERIAL_PREFIX}} NNN："
grep -cE "^# ${SERIAL_PREFIX} [0-9]+：" "$FILE"
# 期望: ≥ 1

# 6. 末尾 CTA 话术存在
grep -c "$CTA_KEYWORD" "$FILE"
# 期望: ≥ 1

# 7. 参与机制关键词（投票 / 免费 / 捐助 / 分红）
grep -cE "(第 [1-9] 档|收到.*票|免费使用|分红|捐助|报名|试玩|加入|投资|预约)" "$FILE"
# 期望: ≥ 3

# 8. 中文字数（1200-1800）
python3 -c "import re; t=open('$FILE').read(); print(len(re.findall(r'[\u4e00-\u9fff]', t)))"
# 期望: 1200-1800
```

---

## 通用通过标准

| # | 项 | 通过值 |
|---|----|--------|
| 1 | 七段齐全 | 7 ✅ |
| 2 | 技术词命中 | 0 ✅ |
| 3 | "我" | ≥ 5 ✅ |
| 4 | 品牌口号 | ≥ 1 ✅ |
| 5 | 标题前缀 | ≥ 1 ✅ |
| 6 | 末尾 CTA | ≥ 1 ✅ |
| 7 | 参与机制关键词 | ≥ 3 ✅ |
| 8 | 中文字数 | 1200-1800 ✅ |

任意一项不达标，回到对应章节修订。

---

## 不同场景的"参与机制关键词"提示

参与机制段（第 6 段）的关键词随场景变化，下面是反作弊参考表：

| 场景 | 常用关键词 |
|------|----------|
| 需求文档 | 投票 / 早鸟回报 / 共建者 / 捐助 / 分红 |
| 游戏策划 | 试玩 / 内测 / 反馈 / 共创 / 社群 |
| 创业点子 | 投资 / 联创 / 顾问 / 小额捐助 / 占股 |
| 旅行规划 | 同行 / 拼团 / 报名 / 预约 / 体验官 |
| 课程设计 | 报名 / 试听 / 早鸟价 / 学习社群 / 共学 |

> 自检脚本默认是"需求文档"关键词列表；其他场景请用对应列表替换 #7 命令。