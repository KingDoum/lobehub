// Only intrinsically self-contained requests can dispense with tool evidence.
const externalWork =
  /文件|附件|服务|机器|日志|系统|项目|接口|状态|端口|邮件|提交|交付|安装|升级|导出|推送|支付|转账|订单|下单|\b(?:server|service|logs?|orders?|payments?|export|publish|commit|push|modify|remove|generate)\b|链接|网页|读回|写入|保存|创建|生成|调用|工具|测试|运行|执行|修改|修复|部署|发布|发送|删除|数据库|查询|搜索|下载|上传|https?:|\b(?:file|attachment|create|write|save|tool|run|execute|deploy|build|test|send|delete|fetch|search|update|install|fix)\b/iu;
export function textDelivery(goal: string) {
  if (goal.length > 6000 || externalWork.test(goal)) return false;
  return /^(?:请|帮我|请帮我)?(?:检查|判断|验证|计算|核对)(?:以下|这个|下列|一下)?(?:等式|算式|表达式|命题|句子|说法|[\s:：]*-?\d+\s*[+*/×÷=-])|^(?:请|请帮我|帮我)?(?:翻译|总结|概括|改写|润色)[^：:\n]{0,60}[:：\n]\s*\S|^(?:please )?(?:(?:check|verify|evaluate|calculate) (?:the |this )?(?:equation|expression|statement|\d+\s*[+*/×÷=-])|(?:translate|summari[sz]e|rewrite) [^:\n]{0,60}[:\n]\s*\S)/iu.test(
    goal.trim(),
  );
}

// A deterministic veto supplements independent review for unambiguous claims.
export function answerConflict(goal: string, reply: string) {
  if (!/(?:等式|算式|equation|(?:检查|判断|验证|check|verify)\s*\d)/iu.test(goal)) return false;
  if (/\d\s*[+*/-]\s*\d+\s*[+*/-]|=\s*\d+\s*[+*/-]/u.test(goal)) return false;
  const equations = [
    ...goal.matchAll(
      /(?<![\d.+*/−-])(\d{1,9})\s*([+*-])\s*(\d{1,9})\s*=\s*(-?\d{1,18})(?![\d.+*/-])/gu,
    ),
  ];
  if (
    equations.length !== 1 ||
    !/^(?:正确|错误|true|false)[。.!！]?$/iu.test(reply.trim()) ||
    /不成立|是否错误|是否有误|incorrect|false statement/iu.test(goal)
  )
    return false;
  const [, a, op, b, c] = equations[0];
  const x = BigInt(a),
    y = BigInt(b);
  const result = op === '+' ? x + y : op === '-' ? x - y : x * y;
  return (result === BigInt(c)) !== /^(?:正确|true)/iu.test(reply.trim());
}

const numericReadback =
  /(?:actual content|readback(?: result)?|读回(?:结果|内容)?|文件内容|实际内容)\s*(?:is\b|为|是|[:：=])?\s*[`"“']?(-?\d+(?:\.\d+)?)(?=[`"”'。！,，\s]|\.(?:\s|$)|$)/giu;

export function readbackConflict(goal: string, reply: string, observations: string[]) {
  const extract = (text: string) => [...text.matchAll(numericReadback)].map((match) => match[1]);
  const values = new Set(observations.flatMap(extract));
  if (values.size !== 1) return;
  const targets = [
    ...goal.matchAll(
      /(?:内容|content)\s*(?:is\b|为|是|[:：=])?\s*[`"“']?(-?\d+(?:\.\d+)?)(?=[`"”'。！,，\s]|并|$)/giu,
    ),
  ];
  if (targets.length === 1 && !values.has(targets[0][1]))
    return 'Persisted content differs from the requested value. Repair the deliverable within the approved scope, verify again and report the observed result.';
  if (extract(reply).some((value) => !values.has(value)))
    return 'Reported value conflicts with persisted readback. Verify read-only and correct the reply. Do not repeat writes.';
}
