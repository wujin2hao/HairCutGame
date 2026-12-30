// 帖子内容：stars / total 决定赞踩与语气，诊断只决定聊什么。无 DOM 依赖，返回的全部文本都须以 textContent 写入。
import { SHOP } from '../config.js';
import { KIND, STYLE_KIND } from './SocialDiagnosis.js';

const SIDE = { left: '左边', right: '右边' };
const where = (d) => (d.side === 'middle' ? '正中间那根' : `${SIDE[d.side]}第 ${d.nth} 根`);
const other = (side) => (side === 'left' ? 'right' : 'left');

/** 每种诊断：caption 女孩配文，comments 网友热评。参数 d 为诊断结果 */
const HARSH = {
  [KIND.BARELY_CUT]: (d) => (d.cutCount === 0 ? {
    caption: '剪完了。对，这是剪完之后。',
    comments: ['请把 before 和 after 标一下，我分不出来', `${d.uncutCount} 根头发，一根没少，理发师很尊重生命`, '剪了个寂寞，还付了钱'],
  } : !d.half ? {
    caption: `TA 剪了 ${d.cutCount} 根，然后说好了。`,
    comments: [`一共就动了 ${d.cutCount} 根，是在试剪刀吗`, `还有 ${d.uncutCount} 根在排队等叫号`, '剪了，但好像又没剪'],
  } : {
    caption: '剪到一半，TA 说好了。',
    comments: [`数了，还有 ${d.uncutCount} 根没剪，是分期付款吗`, '理发师是不是中途下班了', '这叫未完待续'],
  }),
  [KIND.NOT_LISTENED]: () => ({
    caption: '我比划了半天要多长，TA 一个字都没听进去。',
    comments: ['沟通全靠猜，猜完还很自信', '你比划的时候 TA 在想晚饭吧', '不是手艺的问题，是耳朵的问题'],
  }),
  [KIND.ANTENNA]: (d) => ({
    caption: !d.neat ? '本来就不太齐，还给我留了根天线。' : d.strands === 1 ? '就差一根。就，差，一，根。' : `就差 ${d.strands} 根。TA 说看不出来。`,
    comments: [`${where(d)}是有编制吗，动都不敢动`, '留着收信号的，懂的都懂', `强迫症看到${where(d)}，已经报警了`],
  }),
  [KIND.CHOPPY]: (d) => ({
    caption: '我的刘海，现在有城墙垛口了。',
    comments: ['这是刘海还是心电图', `从左看到右拐了 ${d.reversals} 次弯，看晕了`, '理发师是一边蹦迪一边剪的吗'],
  }),
  [KIND.SLOPE]: (d) => ({
    caption: '我没有歪头。是刘海歪了。',
    comments: [`从${SIDE[other(d.longSide)]}到${SIDE[d.longSide]}一路下坡，建议加个扶手`, '把手机斜过来看就齐了', `${SIDE[d.longSide]}是不是多收了一份钱`],
  }),
  [KIND.TOO_SHORT]: (d) => ({
    caption: d.aboveBrow ? '眉毛：好久不见。' : '说好的只剪一点点。',
    comments: [d.aboveBrow ? '眉毛第一次见到太阳' : '「一点点」是理发界最大的谎言', '没事的，头发会长的（大概三个月）', '帽子链接要吗姐妹'],
  }),
  [KIND.WRONG_LENGTH]: (d) => ({
    caption: `剪得很齐。但我要的不是这个长度。`,
    comments: ['非常专业地剪了另一个发型', d.direction === 'short' ? '齐是真的齐，短也是真的短' : '齐是真的齐，但跟没剪够一样', '尺子带了，需求没带'],
  }),
  [KIND.SO_SO]: () => ({
    caption: '说不上哪里怪，但就是哪里都怪。',
    comments: ['每一处都差一点，加起来差很多', '远看还行，别走近', '理发师尽力了，也就到这了'],
  }),
};

const MILD = {
  [KIND.NOT_LISTENED]: () => ({
    caption: '好看的～就是和我比划的不太一样。',
    comments: ['挺好看的呀，下次多比划两遍', '沟通差一点点，手艺没问题'],
  }),
  [KIND.SLOPE]: (d) => ({
    caption: '挺喜欢的！仔细看有一点点斜。',
    comments: [`${SIDE[d.longSide]}好像长了一丢丢，不说看不出来`, '微微斜一点反而自然'],
  }),
  [KIND.WRONG_LENGTH]: (d) => ({
    caption: `挺齐的，就是稍微${d.direction === 'short' ? '短' : '长'}了一点点。`,
    comments: [d.direction === 'short' ? '过几天长一点就刚刚好' : '再修一点点就完美了', '切口很齐，手挺稳的'],
  }),
  [KIND.SO_SO]: () => ({
    caption: '嗯，挺不错的～有一点点小瑕疵。',
    comments: ['小瑕疵而已，整体很可爱', '不凑近看完全没问题'],
  }),
};

const PERFECT = {
  caption: '太完美了！就是这个！',
  comments: ['这刘海是用激光水平仪剪的吧', '求店铺地址，现在就出门', '直线本线，强迫症看哭了', '理发师的手是焊在空中的吗'],
};

/** 特殊造型：先按 HairStyles 注册表的 id，再按星级取文案，缺了就退回该星级的通用文案。只聊成品造型与自由发挥，不提具体长度 */
export const STYLED = {
  hime: {
    2: {
      caption: '说好只修刘海，结果给我剪了个公主切……居然还挺好看？',
      comments: [
        '公主切！两边的层次好利落', '顾客：修个刘海。理发师：公主请坐', '没按要求剪，但我愿意原谅 TA',
        '自由发挥还能这么对称，有点东西', '下次去是不是要先行礼',
      ],
    },
  },
};

const SECONDARY = {
  collapsed: '前半段大师附体，后半段是不是手抽筋了',
  recovered: '后半段才睡醒是吧，前半段拿人家练手呢',
};

const GENERAL = {
  3: ['已收藏，下次直接拿这张给理发师看', '这家可以，放心冲'],
  2: ['可以的，会考虑去试试', '比我上次剪的好多了'],
  1: ['先观望一下，不急着去', '脸在江山在，刘海随它吧'],
  0: ['感谢姐妹排雷', '笑着点进来，沉默着退出去', '保存了，心情不好的时候看'],
};

const USERS = ['今天也没睡醒', '奶茶三分糖', '路过的猫', '一颗土豆', '不想上班', '月亮邮递员', '小熊软糖', '在线吃瓜', '晚风和橘子', '匿名海獭'];

/** 各星级：total 区间、好评率区间、热度（投票总数）区间。平庸局冷清，神作与灾难都热闹 */
const TIERS = {
  0: { total: [0, 49], approval: [0.03, 0.14], votes: [2400, 900] },
  1: { total: [50, 69], approval: [0.22, 0.4], votes: [180, 110] },
  2: { total: [70, 89], approval: [0.72, 0.88], votes: [240, 460] },
  3: { total: [90, 100], approval: [0.94, 0.99], votes: [1600, 3200] },
};

/** 赞踩对象是理发店；同星级内好评率随 total 单调上升，rng 只影响热度 */
export function audienceFor({ stars, total }, rng = Math.random) {
  const tier = TIERS[stars];
  const k = (total - tier.total[0]) / (tier.total[1] - tier.total[0]);
  const mix = ([a, b]) => a + (b - a) * k;
  const votes = Math.round(mix(tier.votes) * (0.9 + rng() * 0.2));
  const likes = Math.round(votes * mix(tier.approval));
  return {
    likes,
    dislikes: votes - likes,
    views: Math.round(votes * (14 + rng() * 6)),
    comments: Math.max(4, Math.round(votes * (0.06 + rng() * 0.04))),
  };
}

/** 没听懂要求时照片是好看的，收尾评论只能聊沟通，不能嘲外观 */
const NOT_LISTENED_GENERAL = ['建议下次直接带张照片去', '下次把要求写在纸上，让 TA 念一遍', '沟通是门手艺，这家还没学会'];

function shuffled(items, rng) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function copyFor(stars, primary) {
  const styled = primary.kind === STYLE_KIND;
  if (styled && STYLED[primary.style]?.[stars]) return STYLED[primary.style][stars];
  if (stars === 3) return PERFECT;
  return (stars === 2 ? MILD : HARSH)[styled ? KIND.SO_SO : primary.kind](primary);
}

export function buildPost(score, { primary, secondary }, rng = Math.random) {
  const { stars } = score;
  const copy = copyFor(stars, primary);
  const audience = audienceFor(score, rng);
  // 第一条固定为诊断热评（通常带真实数据），其余随机
  const [lead, ...rest] = copy.comments;
  const texts = [lead, shuffled(rest, rng)[0]];
  if (secondary) texts.push(SECONDARY[secondary.kind]);
  const closing = stars <= 1 && primary.kind === KIND.NOT_LISTENED ? NOT_LISTENED_GENERAL : GENERAL[stars];
  texts.push(shuffled(closing, rng)[0]);

  const users = shuffled(USERS, rng);
  const top = (audience.likes + audience.dislikes) * (0.5 + rng() * 0.2);
  return {
    ...audience,
    caption: copy.caption,
    hotComments: texts.map((text, i) => ({ user: users[i], text, likes: Math.max(1, Math.round(top / (i + 1) ** 1.6)) })),
  };
}

const graphemes = (text) => (Intl.Segmenter
  ? Array.from(new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(text), (g) => g.segment)
  : [...text]);
/** 只剩空白、零宽字符、变体选择符等看不见的内容 */
const INVISIBLE = /^[\s\p{Default_Ignorable_Code_Point}\u2800]*$/u;

/** 去控制符（保留组合 Emoji 所需的 ZWJ）、首尾空白与开头的 #，按字素限长；看不见的名字回到默认 */
export function normalizeShopName(raw) {
  const text = String(raw ?? '')
    .replace(/(?!\u200D)[\p{Cc}\p{Cf}]/gu, '')
    .replace(/^[\s#\uFF03\u200D\uFE0F]+/u, '')
    .replace(/\s+/g, ' ');
  let name = '', count = 0;
  for (const g of graphemes(text)) {
    // 单个字素可以叠加任意多组合符，因此同时限制总长度
    if (++count > SHOP.MAX_LENGTH || name.length + g.length > SHOP.MAX_UNITS) break;
    name += g;
  }
  name = name.trim();
  return INVISIBLE.test(name) ? SHOP.DEFAULT_NAME : name;
}
