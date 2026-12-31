#!/usr/bin/env node
// Refuses promises that server code keeps between requests. See README.md.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const WHY = 'Workers settles a promise only in the request that made it, so one kept by a cancelled request never settles and every later request that waits for it fails.';
export const REPAIR = `Keep the finished value instead:
  let value: Value | undefined;
  async function read() {
    if (value === undefined) value = await load();
    return value;
  }
Where it cannot happen, say why on the line or above it: // kept-promise-ok: <reason>`;

const ALLOW = /kept-promise-ok:[ \t]*[^\s*]/;
const BROWSER_ONLY = /kept-promise-browser-only:[ \t]*[^\s*]/;
const SKIPPED_DIRS = /^(node_modules|dist|build|coverage|components|hooks|client|panel|browser|test|tests|__tests__|__mocks__|e2e|fixtures|scripts|public|docs|examples|\..*)$/;
const SKIPPED_FILES = /(\.(test|spec|client|gen|config)\.|\.d\.[cm]?ts$)/;
const SOURCE = /\.[cm]?tsx?$/;
const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
// A function type that returns a promise stores no promise.
const CALLABLE_TYPES = new Set(['TSFunctionType', 'TSConstructorType', 'TSMethodSignature', 'TSCallSignatureDeclaration', 'TSConstructSignatureDeclaration']);
const PROMISE_STATICS = new Set(['resolve', 'reject', 'all', 'allSettled', 'race', 'any']);

const isNode = (value) => Boolean(value) && typeof value.type === 'string';

function children(node) {
  const found = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue;
    if (Array.isArray(value)) found.push(...value.filter(isNode));
    else if (isNode(value)) found.push(value);
  }
  return found;
}

const typeArguments = (node) => (node.typeArguments ?? node.typeParameters)?.params ?? [];
const typeName = (node) => node.typeName?.name ?? node.typeName?.right?.name ?? node.expression?.name;

/** Does a value of this type hold a promise? Follows the types declared in the same file. */
function holds(type, file, seen = new Set()) {
  if (!isNode(type) || CALLABLE_TYPES.has(type.type)) return false;
  if (type.type === 'TSTypeReference') {
    const name = typeName(type);
    const args = typeArguments(type);
    if (name === 'Promise' || name === 'PromiseLike') return true;
    if (name === 'Awaited') return false;
    // Keyed by the request itself: only that request finds its own entry.
    if (name === 'WeakMap' && args[0]?.type === 'TSTypeReference' && typeName(args[0]) === 'Request') return false;
    if (name === 'ReturnType') return args[0]?.type === 'TSTypeQuery' && file.asyncNames.has(args[0].exprName?.name);
    if (file.types.has(name) && !seen.has(name)) {
      seen.add(name);
      if (holds(file.types.get(name), file, seen)) return true;
    }
    return args.some((arg) => holds(arg, file, seen));
  }
  return children(type).some((child) => holds(child, file, seen));
}

const annotation = (node) => node?.typeAnnotation?.typeAnnotation;

/** Is this expression a promise that has not been awaited? Only what one file can tell. */
function isPromise(node, file, scope, seen = new Set()) {
  if (!isNode(node)) return false;
  const again = (child) => isPromise(child, file, scope, seen);
  switch (node.type) {
    case 'ImportExpression': return true;
    case 'NewExpression':
      if (node.callee.name === 'Promise') return true;
      // Typed so, or filled with promises in the constructor call: `new Map([["a", fetch(a)]])`.
      return ['Map', 'WeakMap', 'Set', 'Array'].includes(node.callee.name)
        && (constructed(node, file) || node.arguments.some(again));
    case 'CallExpression': {
      const { callee } = node;
      if (callee.type === 'Import') return true;
      if (callee.type === 'Identifier') return callee.name === 'fetch' || (file.asyncNames.has(callee.name) && !scope.has(callee.name));
      if (FUNCTIONS.has(callee.type)) return callee.async === true;
      if (callee.type !== 'MemberExpression') return false;
      const method = callee.property.name;
      if (callee.object.name === 'Promise') return PROMISE_STATICS.has(method);
      if (callee.object.type === 'MemberExpression' && callee.object.object.name === 'crypto' && callee.object.property.name === 'subtle') return true;
      // `.catch` alone also belongs to schema libraries.
      if (method === 'then') return true;
      return (method === 'catch' || method === 'finally') && again(callee.object);
    }
    case 'Identifier': {
      const local = scope.get(node.name);
      if (!local?.init || seen.has(local)) return false;
      seen.add(local);
      return isPromise(local.init, file, scope, seen);
    }
    case 'ConditionalExpression': return again(node.consequent) || again(node.alternate);
    case 'LogicalExpression': return again(node.left) || again(node.right);
    case 'AssignmentExpression': return again(node.right);
    case 'SequenceExpression': return again(node.expressions.at(-1));
    case 'ObjectExpression': return node.properties.some((property) => !property.method && again(property.value ?? property.argument));
    case 'ArrayExpression': return node.elements.some(again);
    case 'TSAsExpression': case 'TSSatisfiesExpression':
      return holds(node.typeAnnotation, file) || again(node.expression);
    case 'TSNonNullExpression': case 'ParenthesizedExpression': case 'ChainExpression': return again(node.expression);
    default: return false;
  }
}

/** `new Map<string, Promise<T>>()` and its like. */
function constructed(node, file) {
  const args = typeArguments(node);
  if (node.callee.name === 'WeakMap' && args[0] && typeName(args[0]) === 'Request') return false;
  return args.some((arg) => holds(arg, file));
}

/** A map keyed by the request: only that request finds what it put there. */
function byRequest(declarator) {
  const type = annotation(declarator.id);
  const args = type ? typeArguments(type) : declarator.init?.type === 'NewExpression' ? typeArguments(declarator.init) : [];
  const name = type ? typeName(type) : declarator.init?.callee?.name;
  return name === 'WeakMap' && args[0]?.type === 'TSTypeReference' && typeName(args[0]) === 'Request';
}

/**
 * Names a function binds for its whole body; they hide the module's. `let`, `const`, classes and functions of
 * an inner block hide it only in that block (`blockBindings`). An ordinary function, unlike an arrow, also
 * binds its own `this`.
 */
function bindings(fn) {
  const names = new Map();
  const bind = (pattern, info = {}) => bindPattern(names, pattern, info);
  fn.params.forEach((param) => bind(param));
  if (fn.type !== 'ArrowFunctionExpression') names.set('this', { node: fn });
  const vars = (node) => {
    if (node.type === 'VariableDeclaration' && node.kind === 'var') node.declarations.forEach((d) => bind(d.id, { init: d.init, node: d }));
    if (!FUNCTIONS.has(node.type)) children(node).forEach(vars);
  };
  if (fn.body) {
    vars(fn.body);
    if (fn.body.type === 'BlockStatement') for (const [name, info] of blockBindings(fn.body)) names.set(name, info);
  }
  return names;
}

function bindPattern(names, pattern, info = {}) {
  if (!isNode(pattern)) return;
  if (pattern.type === 'Identifier') names.set(pattern.name, info);
  else if (pattern.type === 'Property') bindPattern(names, pattern.value, info);
  else if (pattern.type === 'AssignmentPattern') bindPattern(names, pattern.left, info);
  else if (pattern.type === 'RestElement') bindPattern(names, pattern.argument, info);
  else children(pattern).forEach((child) => bindPattern(names, child, info));
}

/** Names a block, a loop head or a catch clause binds for itself alone. */
function blockBindings(node) {
  const names = new Map();
  const lexical = (statement) => {
    if (!isNode(statement)) return;
    if (statement.type === 'VariableDeclaration' && statement.kind !== 'var') {
      statement.declarations.forEach((d) => bindPattern(names, d.id, { init: d.init, node: d }));
    }
    if ((statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') && statement.id) {
      names.set(statement.id.name, { node: statement });
    }
  };
  if (node.type === 'BlockStatement' || node.type === 'StaticBlock') node.body.forEach(lexical);
  if (node.type === 'ForStatement') lexical(node.init);
  if (node.type === 'ForInStatement' || node.type === 'ForOfStatement') lexical(node.left);
  if (node.type === 'CatchClause') bindPattern(names, node.param, { node });
  return names;
}

/** The scope inside `node`, given the scope around it. */
function enter(node, scope) {
  if (FUNCTIONS.has(node.type)) return new Map([...scope, ...bindings(node)]);
  const own = blockBindings(node);
  return own.size ? new Map([...scope, ...own]) : scope;
}

const rootName = (node) => {
  let current = node;
  while (current?.type === 'MemberExpression' || current?.type === 'TSNonNullExpression' || current?.type === 'ChainExpression') {
    current = current.object ?? current.expression;
  }
  return current?.type === 'Identifier' ? current.name : current?.type === 'ThisExpression' ? 'this' : undefined;
};

const statements = (program) => program.body.map((statement) =>
  (statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration') && statement.declaration
    ? { statement, node: statement.declaration }
    : { statement, node: statement });

/** Everything a single file says about its own types and async functions. */
function read(path, code, parse) {
  const { program, comments } = parse(path, code);
  const file = { path, code, program, comments, types: new Map(), asyncNames: new Set(), imports: new Map(), lineStarts: [0] };
  for (let index = code.indexOf('\n'); index !== -1; index = code.indexOf('\n', index + 1)) file.lineStarts.push(index + 1);
  const returnsPromise = (fn) => fn.async === true || (annotation({ typeAnnotation: fn.returnType }) && typeName(fn.returnType.typeAnnotation) === 'Promise');
  for (const { node } of statements(program)) {
    if (node.type === 'TSInterfaceDeclaration') file.types.set(node.id.name, node.body);
    if (node.type === 'TSTypeAliasDeclaration') file.types.set(node.id.name, node.typeAnnotation);
    if (node.type === 'FunctionDeclaration' && node.id && returnsPromise(node)) file.asyncNames.add(node.id.name);
    if (node.type === 'VariableDeclaration') {
      for (const declarator of node.declarations) {
        if (FUNCTIONS.has(declarator.init?.type) && returnsPromise(declarator.init)) file.asyncNames.add(declarator.id.name);
      }
    }
    if (node.type === 'ImportDeclaration') {
      for (const specifier of node.specifiers) {
        if (specifier.imported?.name) file.imports.set(specifier.local.name, { name: specifier.imported.name, from: node.source.value });
      }
    }
  }
  return file;
}

function lineOf(file, offset) {
  let low = 0;
  let high = file.lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (file.lineStarts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}

/** A reason on the line itself, or in the comments directly above it. */
function allowed(file, offset) {
  let line = lineOf(file, offset);
  const onLine = (number) => file.comments.filter((comment) => lineOf(file, comment.start) <= number && lineOf(file, comment.end - 1) >= number);
  if (onLine(line).some((comment) => ALLOW.test(comment.value))) return true;
  for (line -= 1; line > 0; line -= 1) {
    const found = onLine(line);
    const start = file.lineStarts[line - 1];
    const commentOnly = found.length && /^\s*(\/\/|\/\*|\*)/.test(file.code.slice(start, file.lineStarts[line]));
    if (!commentOnly) return false;
    if (found.some((comment) => ALLOW.test(comment.value))) return true;
  }
  return false;
}

/**
 * Walks `root`, calling `write` for every place that puts a promise into one of `owned`
 * (a map of name to declaration), skipping names that an inner function binds itself.
 */
function writes(root, file, owned, write, scope = new Map(), inside = 0) {
  const next = enter(root, scope);
  const depth = inside + (FUNCTIONS.has(root.type) ? 1 : 0);
  const mine = (name) => owned.has(name) && (!next.has(name) || next.get(name).node === owned.get(name));
  if (root.type === 'AssignmentExpression') {
    const name = rootName(root.left);
    if (name && mine(name) && isPromise(root.right, file, next)) write(name, root, depth);
  }
  if (root.type === 'CallExpression' && root.callee.type === 'MemberExpression' && ['set', 'push', 'add', 'unshift'].includes(root.callee.property.name)) {
    const name = rootName(root.callee.object);
    if (name && mine(name) && root.arguments.some((arg) => isPromise(arg, file, next))) write(name, root, depth);
  }
  for (const child of children(root)) writes(child, file, owned, write, next, depth);
}

/** Why a declaration itself keeps a promise, or undefined. */
function declared(declarator, file) {
  if (holds(annotation(declarator.id), file)) return 'is typed to hold a promise';
  if (declarator.init && !FUNCTIONS.has(declarator.init.type) && isPromise(declarator.init, file, new Map())) return 'is given a promise';
  return undefined;
}

/** Classes and factories that keep a promise in their own state. */
function holders(file) {
  const found = new Map();
  for (const { node } of statements(file.program)) {
    if (node.type === 'ClassDeclaration' && node.id) {
      let at;
      for (const member of node.body.body) {
        if ((member.type === 'PropertyDefinition' || member.type === 'AccessorProperty') && !member.static
          && (holds(annotation(member), file) || (member.value && !FUNCTIONS.has(member.value.type) && isPromise(member.value, file, new Map())))) at ??= member.start;
        const value = member.value;
        // `this` is the instance in the method and its arrows; a nested ordinary function binds its own.
        if (value && FUNCTIONS.has(value.type) && !member.static) writes(value, file, new Map([['this', value]]), (_, write) => { at ??= write.start; }, new Map());
      }
      if (at !== undefined && !allowed(file, at)) found.set(node.id.name, lineOf(file, at));
    }
    // Factories: function declarations, and arrows or function expressions given a name.
    const factories = node.type === 'FunctionDeclaration' && node.id ? [[node.id.name, node]]
      : node.type === 'VariableDeclaration'
        ? node.declarations.filter((d) => d.id.type === 'Identifier' && FUNCTIONS.has(d.init?.type)).map((d) => [d.id.name, d.init])
        : [];
    for (const [name, fn] of factories) {
      const at = factory(fn, file);
      if (at !== undefined && !allowed(file, at)) found.set(name, lineOf(file, at));
    }
  }
  return found;
}

/** Where a factory keeps a promise for the function it returns, or undefined. */
function factory(fn, file) {
  if (fn.async || fn.body?.type !== 'BlockStatement') return undefined;
  const own = new Map();
  const locals = (child) => {
    if (FUNCTIONS.has(child.type)) return;
    if (child.type === 'VariableDeclarator' && child.id.type === 'Identifier') own.set(child.id.name, child);
    children(child).forEach(locals);
  };
  locals(fn.body);
  let at;
  // Only what a returned function changes later outlives the call.
  for (const child of fn.body.body) {
    writes(child, file, own, (name, write, depth) => {
      if (depth > 0 && !allowed(file, own.get(name).start)) at ??= write.start;
    }, enter(fn, new Map()));
  }
  const later = new Set();
  const assigned = (child, depth) => {
    if (depth > 0 && child.type === 'AssignmentExpression' && own.has(rootName(child.left))) later.add(rootName(child.left));
    if (depth > 0 && child.type === 'CallExpression' && child.callee.property?.name === 'set') later.add(rootName(child.callee.object));
    children(child).forEach((inner) => assigned(inner, depth + (FUNCTIONS.has(child.type) ? 1 : 0)));
  };
  assigned(fn.body, 0);
  // A promise made once in the call and read by a function it returns lives as long as that function.
  const readLater = new Set();
  const reads = (child, scope, depth) => {
    const next = enter(child, scope);
    const deeper = depth + (FUNCTIONS.has(child.type) && child !== fn ? 1 : 0);
    if (child.type === 'Identifier' && deeper > 0 && own.has(child.name) && next.get(child.name)?.node === own.get(child.name)) readLater.add(child.name);
    for (const [key, value] of Object.entries(child)) {
      if (key === 'parent' || (key === 'property' && child.type === 'MemberExpression' && !child.computed)
        || (key === 'key' && !child.computed && (child.type === 'Property' || child.type === 'PropertyDefinition' || child.type === 'MethodDefinition'))) continue;
      for (const inner of Array.isArray(value) ? value : [value]) if (isNode(inner)) reads(inner, next, deeper);
    }
  };
  reads(fn, new Map(), 0);
  for (const [name, declarator] of own) {
    if ((later.has(name) || readLater.has(name)) && declared(declarator, file) && !allowed(file, declarator.start)) at ??= declarator.start;
  }
  return at;
}

const stripExtension = (path) => path.replace(/\.([cm]?[jt]sx?)$/, '');

const moduleName = (path) => {
  const name = basename(path).replace(/\.([cm]?[jt]sx?)$/, '');
  return name === 'index' ? basename(dirname(path)) : name;
};

/** `sources` are `{ path, code }`; answers every kept promise, in file and line order. */
export function check(sources, parse) {
  const files = sources.map(({ path, code }) => read(path, code, parse))
    .filter((file) => !file.comments.some((comment) => BROWSER_ONLY.test(comment.value)));
  const kept = files.flatMap((file) => [...holders(file)].map(([name, line]) => ({ name, line, path: file.path })));
  const hits = [];
  for (const file of files) {
    const owned = new Map();
    const reported = new Set();
    const report = (name, offset, what) => {
      if (reported.has(name)) return;
      reported.add(name);
      hits.push({ file: file.path, line: lineOf(file, offset), name, what });
    };
    // The holder a value is, or carries in an object or a list.
    const holder = (value) => {
      if (!isNode(value) || FUNCTIONS.has(value.type)) return undefined;
      if (value.type === 'NewExpression' || value.type === 'CallExpression') {
        const local = value.callee.name;
        const imported = file.imports.get(local);
        return kept.find((candidate) => {
          if (!imported) return candidate.name === local && candidate.path === file.path;
          if (candidate.name !== imported.name) return false;
          // A relative import names one file: resolve it from the importing file's folder.
          if (imported.from.startsWith('.')) {
            const target = stripExtension(posix.normalize(posix.join(posix.dirname(file.path), imported.from)));
            const own = stripExtension(candidate.path);
            return own === target || own === `${target}/index`;
          }
          // An alias cannot be resolved here, so its base name must match. A workspace package re-exports
          // from its index, so only the name can be matched there.
          const byAlias = /^(@\/|~\/|#)/.test(imported.from);
          return !byAlias || moduleName(candidate.path) === moduleName(imported.from);
        });
      }
      for (const child of children(value)) {
        const found = holder(child);
        if (found) return found;
      }
      return undefined;
    };
    const instance = (name, value, offset) => {
      const found = holder(value);
      if (found && !allowed(file, offset)) report(name, offset, `keeps ${found.name}, which holds a promise (${found.path}:${found.line})`);
    };
    for (const { statement, node } of statements(file.program)) {
      if (node.declare) continue;
      if (node.type === 'VariableDeclaration') {
        for (const declarator of node.declarations) {
          const name = declarator.id.name ?? file.code.slice(declarator.id.start, declarator.id.end);
          if (byRequest(declarator)) continue;
          owned.set(name, declarator);
          const why = declared(declarator, file);
          if (why) {
            if (allowed(file, statement.start) || allowed(file, declarator.start)) reported.add(name);
            else report(name, declarator.start, why);
          }
          instance(name, declarator.init, statement.start);
        }
      } else if (statement.type === 'ExportDefaultDeclaration' && !FUNCTIONS.has(node.type) && !node.type.endsWith('Declaration')) {
        if (isPromise(node, file, new Map()) && !allowed(file, statement.start)) report('default', statement.start, 'exports a promise');
        instance('default', node, statement.start);
      }
      // Static fields and methods keep their state on the class, which the module keeps.
      if (node.type === 'ClassDeclaration') {
        const name = node.id?.name ?? 'default';
        for (const member of node.body.body) {
          if (!member.static && member.type !== 'StaticBlock') continue;
          if ((member.type === 'PropertyDefinition' || member.type === 'AccessorProperty')
            && (holds(annotation(member), file) || (member.value && !FUNCTIONS.has(member.value.type) && isPromise(member.value, file, new Map())))
            && !allowed(file, member.start)) report(name, member.start, 'keeps a promise in a static field');
          // In a static method or block `this` is the class.
          const body = member.type === 'StaticBlock' ? member : member.value;
          if (body && (FUNCTIONS.has(body.type) || body.type === 'StaticBlock')) {
            writes(body, file, new Map([['this', FUNCTIONS.has(body.type) ? body : null]]), (_, write) => {
              if (!allowed(file, write.start)) report(name, write.start, 'is given a promise in a static member');
            });
          }
        }
        if (node.id) owned.set(node.id.name, node);
      }
    }
    writes(file.program, file, owned, (name, write) => {
      if (!allowed(file, write.start)) report(name, write.start, 'is given a promise');
    });
    // A local of the same name is not the module's.
    const assignedInstances = (node, scope) => {
      const next = enter(node, scope);
      if (node.type === 'AssignmentExpression' && node.left.type === 'Identifier' && owned.has(node.left.name)
        && (!next.has(node.left.name) || next.get(node.left.name).node === owned.get(node.left.name))) instance(node.left.name, node.right, node.start);
      children(node).forEach((child) => assignedInstances(child, next));
    };
    assignedInstances(file.program, new Map());
  }
  return hits.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** The parser the repository already has: the one inside Vite, or Babel. */
export async function loadParser(from) {
  const require = createRequire(join(resolve(from), 'package.json'));
  for (const name of ['vite', 'rolldown/utils', 'oxc-parser', '@babel/parser']) {
    let loaded;
    try {
      loaded = await import(pathToFileURL(require.resolve(name)).href);
    } catch {
      continue;
    }
    if (typeof loaded.parseSync === 'function') {
      return (path, code) => {
        const result = loaded.parseSync(path, code, {});
        if (result.errors?.length) throw new Error(`${path}: ${result.errors[0].message}`);
        return { program: result.program, comments: result.comments };
      };
    }
    const parse = loaded.parse ?? loaded.default?.parse;
    if (name === '@babel/parser' && parse) {
      return (path, code) => {
        const jsx = path.endsWith('x') ? ['jsx'] : [];
        const result = parse(code, { sourceType: 'module', plugins: ['typescript', 'estree', 'decorators-legacy', ...jsx] });
        return { program: result.program, comments: result.comments };
      };
    }
  }
  return null;
}

function* walk(path) {
  if (!statSync(path).isDirectory()) {
    if (SOURCE.test(path) && !SKIPPED_FILES.test(basename(path))) yield path;
    return;
  }
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIPPED_DIRS.test(entry.name)) continue;
    if (entry.isDirectory() || entry.isFile()) yield* walk(join(path, entry.name));
  }
}

export async function main(argv, log = console.log) {
  const paths = [];
  let root = '.';
  let parserFrom;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--root') root = argv[++index];
    else if (argv[index] === '--parser-from') parserFrom = argv[++index];
    else paths.push(argv[index]);
  }
  const places = parserFrom ? [parserFrom] : [root, join(root, 'apps/web')];
  let parse = null;
  for (const place of places) parse ??= await loadParser(place);
  if (!parse) {
    log(`kept-promises: no parser (vite, rolldown, oxc-parser or @babel/parser) from ${places.join(', ')}. Install the repository's packages, or pass --parser-from.`);
    return 2;
  }
  const targets = paths.length ? paths : ['.'];
  const sources = targets.flatMap((target) => [...walk(join(root, target))])
    .map((path) => ({ path: relative(root, path).replaceAll('\\', '/'), code: readFileSync(path, 'utf8') }));
  if (!sources.length) {
    log(`kept-promises: no TypeScript under ${targets.join(', ') || root}.`);
    return 2;
  }
  let hits;
  try {
    hits = check(sources, parse);
  } catch (error) {
    log(`kept-promises: could not read the code: ${error.message}`);
    return 2;
  }
  for (const hit of hits) log(`${hit.file}:${hit.line} ${hit.name} ${hit.what}.`);
  log(hits.length ? `\n${hits.length} kept between requests. ${WHY}\n${REPAIR}` : `kept-promises: ${sources.length} files, nothing kept.`);
  return hits.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
