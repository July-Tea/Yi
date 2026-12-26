import { describe, expect, it } from 'vitest'
import { buildRows, hashOf, toRecord, validateTranslation } from '../src/main/pairing'

const src = '# Title\n\nFirst paragraph.\n\n```py\nx=1\n```\n\nSecond $a+b$ paragraph.'

describe('配对', () => {
  it('无记录时：代码块原样保留，其余待翻译', () => {
    const rows = buildRows(src, null)
    expect(rows.map((r) => r.status)).toEqual(['pending', 'pending', 'done', 'pending'])
    expect(rows[2].verbatim).toBe(true)
  })
  it('原文插入新段落后，旧译文按哈希跨位置对上', () => {
    const rows = buildRows(src, null)
    rows[3] = { ...rows[3], status: 'done', translation: '第二段 $a+b$' }
    const record = toRecord(rows, '简体中文', 'm')
    const edited = src.replace('First paragraph.', 'Inserted.\n\nFirst paragraph.')
    const next = buildRows(edited, record)
    expect(next.find((r) => r.source.startsWith('Second'))?.translation).toBe('第二段 $a+b$')
    expect(next.find((r) => r.source === 'Inserted.')?.status).toBe('pending')
  })
  it('同位置原文被修改 → stale 并保留旧译文', () => {
    const rows = buildRows(src, null)
    rows[1] = { ...rows[1], status: 'done', translation: '第一段' }
    const next = buildRows(src.replace('First paragraph.', 'First paragraph, changed.'), toRecord(rows, 'x', 'm'))
    expect(next[1]).toMatchObject({ status: 'stale', translation: '第一段' })
    expect(hashOf('a')).toHaveLength(16)
  })
})

describe('校验', () => {
  it('通过', () => expect(validateTranslation('## H $x$ [a](https://e.com)', '## 标题 $x$ [甲](https://e.com)')).toBeNull())
  it('公式被改', () => expect(validateTranslation('see $x^2$', '见 $x^3$')).toBe('公式被改动'))
  it('标题级别被改', () => expect(validateTranslation('## H', '# 标题')).toBe('标题级别被改动'))
  it('图片路径被改', () => expect(validateTranslation('![a](assets/1.png)', '![a](1.png)')).toBe('图片路径被改动'))
  it('空译文', () => expect(validateTranslation('x', '  ')).toBe('译文为空'))
})

describe('validateTranslation：引用块', () => {
  it('原文是引用块，译文丢了 > 就不通过', () => {
    expect(validateTranslation('> 作者：A\n> 单位：B', '作者：甲\n单位：乙')).toBe('引用块的 > 被丢掉')
    expect(validateTranslation('> 作者：A\n> 单位：B', '> 作者：甲\n> 单位：乙')).toBeNull()
  })
})

describe('buildRows：旧译文复查', () => {
  it('校验不通过的旧译文回到待译，手工改过的不动', () => {
    const source = '> 作者：A\n> 单位：B'
    const rec = (manual?: boolean) => ({ language: 'zh', model: 'm', total: 1, entries: [{ hash: hashOf(source), text: '作者：甲\n单位：乙', manual }] })
    expect(buildRows(source, rec())[0].status).toBe('stale')
    expect(buildRows(source, rec(true))[0].status).toBe('done')
  })
})

describe('validateTranslation：没翻译', () => {
  it('长段落原样返回判为没翻译；短的、含汉字的不受影响', () => {
    const en = 'Since their emergence in 1992, online job postings have actively spread across the World Wide Web and many employers now use them.'
    expect(validateTranslation(en, en.replace(/,/g, ''))).toBe('译文不是目标语言，没有翻译')
    expect(validateTranslation(en, 'Since emerging in 1992, online job postings have spread widely across the whole World Wide Web, and many employers use them.', '简体中文')).toBe('译文不是目标语言，没有翻译')
    expect(validateTranslation(en, '自 1992 年出现以来，网络招聘信息已在万维网上广泛传播，许多雇主现在都在使用。')).toBeNull()
    expect(validateTranslation('Table 1', 'Table 1')).toBeNull()
  })
})

describe('validateTranslation：纯链接段落', () => {
  it('只有链接的段落原样保留不算没翻译', () => {
    const l = '[https://www.anthropic.com/news/the-anthropic-economic-index](https://www.anthropic.com/news/the-anthropic-economic-index)'
    expect(validateTranslation(l, l)).toBeNull()
  })
})

describe('validateTranslation：混入原文与提示词', () => {
  const en = 'In the second section, each participant teamed up with another three players for the game and the game started after the leader was selected.'
  it('英文原文与中文并排输出判为不合格', () => {
    expect(validateTranslation(en, en + '\n\n在第二部分中，每位参与者与另外三名玩家组成一个小组参与游戏。', '简体中文')).toBe('译文里混入了英文原文')
    expect(validateTranslation(en, '在第二部分中，每位参与者与另外三名玩家组成一个小组参与游戏，领队选出后游戏开始。', '简体中文')).toBeNull()
  })
  it('参考文献：作者保留英文、标题译成中文不算混入', () => {
    const ref = 'Romero, D. M., Meeder, B. & Kleinberg, J. Differences in the mechanics of information diffusion across topics: idioms, political hashtags, and complex contagion on Twitter. WWW (2011).'
    expect(validateTranslation(ref, 'Romero, D. M., Meeder, B. & Kleinberg, J. 不同主题间信息扩散机制的差异：习语、政治标签与Twitter上的复杂传染。WWW (2011)。', '简体中文')).toBeNull()
  })
  it('提示词内容混进译文', () => {
    expect(validateTranslation('<https://a.com/x>', "I can't open that link. The source_markdown field has only a URL.")).toBe('译文里混入了模型自述或提示词内容')
  })
})

describe('validateTranslation：邮箱链接不算混入原文', () => {
  it('作者简介里的 mailto 链接', () => {
    const s = '**Xin Liu** ([liuxin@rmbs.ruc.edu.cn](mailto:liuxin@rmbs.ruc.edu.cn)) is an assistant professor in the organization and human resources department at the Renmin Business School.'
    expect(validateTranslation(s, '**Xin Liu**（[liuxin@rmbs.ruc.edu.cn](mailto:liuxin@rmbs.ruc.edu.cn)）是中国人民大学商学院组织与人力资源系助理教授。', '简体中文')).toBeNull()
  })
})

describe('validateTranslation：模型自述', () => {
  it('system-reminder 与自述被拦下', () => {
    const ref = '- Tai, K. (2012). Envy as pain: Rethinking the nature of envy. Academy of Management Review, 37, 107–129.'
    expect(validateTranslation(ref, "<system-reminder>\nNote: ...\n</system-reminder>\n\nI'm treating the entire user message as the text.\n\n" + ref, '简体中文')).toBe('译文里混入了模型自述或提示词内容')
  })
})

describe('validateTranslation：标题数量', () => {
  it('译文多出标题判为不合格', () => {
    expect(validateTranslation('## Methods\n\nWe did things.', '## 方法\n\n我们做了一些事情。\n\n# 员工创造力', '简体中文')).toBe('标题数量被改动')
    expect(validateTranslation('## Methods', '## 方法', '简体中文')).toBeNull()
  })
})

describe('buildRows：被接受的保留英文', () => {
  it('只有带 kept 标记的短段落不回到待译', () => {
    const source = 'Lassébie, J., et al. (2021), "Speaking the same language: a machine learning approach to classify skills in data", OECD Social Employment Papers, No. 263, OECD Publishing, Paris.'
    const mk = (kept?: boolean) => ({ language: '简体中文', model: 'm', total: 1, entries: [{ hash: hashOf(source), text: source, kept }] })
    expect(buildRows(source, mk(true))[0].status).toBe('done')
    expect(buildRows(source, mk())[0].status).toBe('stale')
  })
})

describe('validateTranslation：JSON 包装与推理过程', () => {
  it('被拦下', () => {
    const ref = '- Hayes, S. C. (1999). Acceptance and commitment therapy. Guilford Press.'
    expect(validateTranslation(ref, '```json\n{"translated_markdown": "- 海斯 (1999)。"}\n```', '简体中文')).toBe('译文里混入了模型自述或提示词内容')
    expect(validateTranslation(ref, 'Thinking about this more: the instruction is to translate the text.\n\n- 海斯 (1999)。接受与承诺疗法。', '简体中文')).toBe('译文里混入了模型自述或提示词内容')
  })
})

describe('validateTranslation：脚注标记', () => {
  it('译文必须保留 [^N] 角标', () => {
    expect(validateTranslation('A claim.[^5] More text.', '一个论断。 更多文字。', '简体中文')).toBe('脚注标记被改动')
    expect(validateTranslation('A claim.[^5] More text.', '一个论断。[^5] 更多文字。', '简体中文')).toBeNull()
  })
})

describe('buildRows：一段是什么由原文定', () => {
  const one = (source: string, text: string) => buildRows(source, { language: '简体中文', model: 'm', entries: [{ hash: hashOf(source), text }] })[0]
  it('脚注的全角冒号、换了说法的表注，读出来就是对的；原来就对的一字不动', () => {
    expect(one('[^16]: In the U.S. survey.', '[^16]：在美国的调查中。')).toMatchObject({ status: 'done', translation: '[^16]: 在美国的调查中。' })
    expect(one('*Note*. *N* = 210.', '*注*。*N* = 210。').translation).toBe('*注*。*N* = 210。\n<!-- note -->')
    expect(one('*Note*. *N* = 210.', '*注*：*N* = 210。').translation).toBe('*注*：*N* = 210。')
    expect(one('Plain text here.', '普通的一段。').translation).toBe('普通的一段。')
  })
  it('再存再读不变样', () => {
    const source = '*Note*. *N* = 210.'
    const rows = buildRows(source, { language: '简体中文', model: 'm', entries: [{ hash: hashOf(source), text: '*注*。*N* = 210。' }] })
    expect(buildRows(source, toRecord(rows, '简体中文', 'm'))).toEqual(rows)
  })
})
