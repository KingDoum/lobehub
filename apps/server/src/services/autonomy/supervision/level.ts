import { isExecution } from './policy';

export type LevelReason =
  | 'manual'
  | 'assignment'
  | 'steps'
  | 'verification'
  | 'external'
  | 'team'
  | 'simple'
  | 'semantic'
  | 'progress';
export interface Routing {
  level: 1 | 2;
  levelReason: LevelReason;
}

// Keep constraints in the original goal. Only the classifier ignores quoted material.
export function currentRequest(raw: string) {
  return raw
    .replaceAll(
      /<(personal_memory_context|personal_memory_tools|previous_conversation|system|system_prompt|lobehub_skills|history|context)(?:\s[^>]*)?>[\s\S]*?<\/\1>/giu,
      '',
    )
    .trim();
}
export function requestText(raw: string) {
  return currentRequest(raw)
    .replaceAll(/```[\s\S]*?(?:```|$)|`[^`\n]+`|^[ \t]*>.*$|“[^”]*”|「[^」]*」|"[^"\n]*"/gmu, ' ')
    .trim();
}

type Choice = Routing | { action: 'terminate' | 'light' | 'full' } | { ambiguous: true };
export function classify(raw: string, assigned = false, toolCalls = 0): Choice | undefined {
  const text = requestText(raw);
  if (!text || /<(?:task|user_feedback|high_priority_instruction|cron_job)\b/iu.test(text)) return;
  const command = /^\/L([012])(?=$|[\s，,:：])/iu.exec(text);
  const body = text
    .slice(command?.[0].length ?? 0)
    .replace(/^[\s，,:：]+/u, '')
    .trim();
  // A progress check does not replace the supervised goal, even after tools run.
  if (
    !assigned &&
    !command &&
    /^(?:请|麻烦)?(?:你|帮我|你帮我)?(?:看看|查一下|看一下|检查一下|汇报一下|说一下)?(?:当前|现在|目前|这个任务|任务)?的?(?:进度|进展)(?:如何|怎么样|怎样|到哪了|到哪一步了)?[？?。！!]*$/u.test(
      body,
    )
  )
    return;
  const control = body.replace(/[。！!\s]+$/u, '');
  if (command?.[1] === '0') return;
  if (!assigned && currentRequest(raw) === text) {
    if (/^(?:停止自治|关闭本次自治|取消自治)$/u.test(control))
      return { action: 'terminate' as const };
    if (
      (!body && command?.[1] === '1') ||
      /^(?:这个|这件事)?(?:不用验收了?|简单处理就行|降为轻量自治)$/u.test(control)
    )
      return { action: 'light' as const };
    if (
      (!body && command?.[1] === '2') ||
      /^(?:这个|这件事)?(?:你)?(?:负责到底|升级为完整自治)$/u.test(control)
    )
      return { action: 'full' as const };
  }
  if (
    !body ||
    /只讨论|仅讨论|先讨论|先聊聊|(?:先别|不要|不|先不)执行|别动手|只聊|^(?:请)?解释一下|only discuss|do not execute/iu.test(
      body,
    )
  )
    return;
  const route = (level: 1 | 2, levelReason: LevelReason) => ({ level, levelReason });
  if (command) return route(command[1] === '2' ? 2 : 1, 'manual');
  if (
    /^(?:请问|如何|怎么|为什么|什么是)|更新了什么|有什么更新|是什么意思|能不能|是否可行|(?:怎么|咋)回事|(?:吗|呢)[？?]?$/u.test(
      body,
    ) &&
    !assigned
  )
    return;
  if (
    !assigned &&
    /^(?:请)?(?:介绍|解释)|(?:是什么|怎么用|触发词|是啥意思|有什么区别)|^讨论/u.test(body)
  )
    return;
  if (/^(?:不要|不用|别|先不)(?:简单处理|全程自主|负责到底)/u.test(body)) return;
  if (/不用验收|简单(?:查一下|处理|看看)|只需查/u.test(body)) return route(1, 'manual');
  if (
    /全程自主|搞定为止|做完(?:后)?(?:并|自己|自行)?验收|全权负责|负责到底/u.test(body) &&
    !/(?:不要|不用|别)(?:全程自主|搞定为止|验收|全权负责|负责到底)/u.test(body)
  )
    return route(2, 'manual');
  if (assigned) return route(2, 'assignment');
  const positive = body
    .split(/[，,。；;\n]/u)
    .filter((part) => !/不要|别|不用|先不|do not|don't/iu.test(part))
    .join('，');
  if (!positive) return;
  const direct =
    /^(?:请)?帮我(?:检查|看看|查查|排查)$/u.test(positive) ||
    /^(?:请|麻烦|请帮我|帮我|你去|你|给我)?(?:查一下|查查|看看|看一下|查下|(?:深入)?研究|排查|诊断|检查|核对|查找|查询|安排|整理|修复|实现|把.+转成|等待|跟踪).+/u.test(
      positive,
    );
  const team = /(?:安排|让|组织|协调|交给).*(?:同事|工程师|agent|协作)|分工协作|多名助手/iu.test(
    positive,
  );
  if (!direct && !team && !isExecution({ goal: positive, toolCalls })) {
    if (
      /^(?:帮我|麻烦你|请你|你来|你去|please )/iu.test(positive) &&
      !/[?？]|解释|讨论|建议|介绍|如何|为什么/u.test(body) &&
      positive.length >= 6 &&
      positive.length <= 800
    )
      return { ambiguous: true as const };
    return;
  }
  if (team) return route(2, 'team');
  if (
    /深入研究|(?:查一下|看一下|看看|排查|调查|检查|诊断).*(?:然后|再|并|，).*(?:研究|分析|排查|调查|诊断)|(?:排查|调查|诊断).*根因/u.test(
      positive,
    )
  )
    return route(2, 'steps');
  if (/等待|等到|完成后|上线后|持续跟踪|wait (?:until|for)/iu.test(positive))
    return route(2, 'external');
  if (
    /验收|自测|回归测试|(?:并|后|再|，|and |then )\s*(?:核对|验证|测试|检查|verify|test)/iu.test(
      positive,
    )
  )
    return route(2, 'verification');
  if (
    /连续执行|连续完成|修复|实现|开发|部署|升级|\b(?:fix|implement|deploy|upgrade)\b|(?:并|然后|之后|再|，|and |then )\s*(?:生成|保存|提交|运行|导出|修改|创建|执行|发布|整理|commit|export|run|create)/iu.test(
      positive,
    )
  )
    return route(2, 'steps');
  return route(1, 'simple');
}
