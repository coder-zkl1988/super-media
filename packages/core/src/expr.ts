/**
 * 算一个只含 x 的式子，比如 sin(x) * x / 2。给“函数图像”动效用。
 * 自己写的小解析器，不用 eval：用户填的式子只能是数字、x、加减乘除乘方和几个数学函数。
 */
const FUNCS: Record<string, (v: number) => number> = { sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp, ln: Math.log, log: Math.log10, sqrt: Math.sqrt, abs: Math.abs };
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

export type Fn = (x: number) => number;

export function parseExpr(source: string): Fn {
  const text = source.replace(/\s+/g, "").replace(/×/g, "*").replace(/÷/g, "/").replace(/π/g, "pi").toLowerCase();
  if (!text) throw new Error("式子是空的。");
  if (text.length > 120) throw new Error("式子太长了。");
  let at = 0;
  const peek = () => text[at] ?? "";
  const fail = (): never => {
    throw new Error(at >= text.length ? "式子没写完。" : `式子的第 ${at + 1} 个字符“${text[at]}”看不懂。能用的有：数字、x、+ - * / ^、括号、pi、e，以及 ${Object.keys(FUNCS).join("、")}。`);
  };

  function sum(): Fn {
    let left = product();
    while (peek() === "+" || peek() === "-") {
      const op = text[at++];
      const a = left;
      const b = product();
      left = op === "+" ? (x) => a(x) + b(x) : (x) => a(x) - b(x);
    }
    return left;
  }
  function product(): Fn {
    let left = unary();
    for (;;) {
      const c = peek();
      // 2x、3sin(x)、(x+1)(x-1) 这种省掉乘号的写法也认。
      const implicit = /[a-z(]/.test(c);
      if (c !== "*" && c !== "/" && !implicit) return left;
      if (!implicit) at += 1;
      const a = left;
      const b = unary();
      left = c === "/" ? (x) => a(x) / b(x) : (x) => a(x) * b(x);
    }
  }
  function unary(): Fn {
    if (peek() === "-") {
      at += 1;
      const inner = unary();
      return (x) => -inner(x);
    }
    if (peek() === "+") at += 1;
    return power();
  }
  function power(): Fn {
    const base = atom();
    if (peek() !== "^") return base;
    at += 1;
    const exponent = unary();
    return (x) => base(x) ** exponent(x);
  }
  function atom(): Fn {
    const c = peek();
    if (c === "(") {
      at += 1;
      const inner = sum();
      if (peek() !== ")") fail();
      at += 1;
      return inner;
    }
    const number = /^\d+(\.\d+)?|^\.\d+/.exec(text.slice(at));
    if (number) {
      at += number[0].length;
      const value = Number(number[0]);
      return () => value;
    }
    const word = /^[a-z]+/.exec(text.slice(at))?.[0] ?? "";
    const fn = Object.keys(FUNCS).find((name) => word.startsWith(name));
    if (fn && text[at + fn.length] === "(") {
      at += fn.length + 1;
      const inner = sum();
      if (peek() !== ")") fail();
      at += 1;
      return (x) => FUNCS[fn]!(inner(x));
    }
    if (word.startsWith("pi")) {
      at += 2;
      return () => CONSTS.pi!;
    }
    if (c === "x") {
      at += 1;
      return (x) => x;
    }
    if (c === "e") {
      at += 1;
      return () => CONSTS.e!;
    }
    return fail();
  }

  const fn = sum();
  if (at < text.length) fail();
  return fn;
}
