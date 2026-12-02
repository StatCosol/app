/* Static inventory only. A route's presence does not authorize assistant execution. */
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '../src');
const output = process.argv[2];
if (!output) throw new Error('Pass an output JSON path');
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.controller.ts')) files.push(full);
  }
}
function decorators(node) {
  return (ts.canHaveDecorators(node) ? ts.getDecorators(node) || [] : []).map(d=>d.expression);
}
function call(node, name) {
  return decorators(node).find(d=>ts.isCallExpression(d) && d.expression.getText()===name);
}
function roles(node) {
  return call(node,'Roles')?.arguments.map(a=>a.getText().replace(/^['"]|['"]$/g,''));
}
walk(root);
const workflows=[];
for (const file of files.sort()) {
  const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);
  for (const node of source.statements) {
    if (!ts.isClassDeclaration(node)) continue;
    const controller=call(node,'Controller');
    if(!controller) continue;
    for(const member of node.members) {
      if(!ts.isMethodDeclaration(member)) continue;
      const method=['Post','Put','Patch','Delete'].find(name=>call(member,name));
      if(!method) continue;
      const route=call(member,method);
      workflows.push({
        module:path.relative(root,file).split(path.sep)[0],
        source:path.relative(path.resolve(__dirname,'..'),file).replaceAll('\\','/'),
        line:source.getLineAndCharacterOfPosition(member.getStart()).line+1,
        controller:node.name?.text,handler:member.name.getText(),
        controllerDeclaration:controller.arguments[0]?.getText() || '',
        method:method.toUpperCase(),route:route.arguments[0]?.getText() || "''",
        declaredRoles:roles(member) ?? roles(node) ?? null,
        publicDecorator:!!call(member,'Public') || !!call(node,'Public'),
        assistantStatus:'NOT_CONNECTED',
        reviewRequired:['Authentication and full guard chain','Tenant and branch scope','Input schema and file handling','Approval and transaction semantics','Idempotency and external side effects','Persisted-result verification','Isolated workflow tests'],
      });
    }
  }
}
const modules={};
for(const workflow of workflows) modules[workflow.module]=(modules[workflow.module]||0)+1;
fs.mkdirSync(path.dirname(path.resolve(output)),{recursive:true});
fs.writeFileSync(output,JSON.stringify({
  purpose:'Application-wide action coverage inventory; not an executable tool allow-list',
  interpretation:'Decorator roles alone do not establish authorization. Public, authentication and device endpoints must be excluded or separately reviewed; do not expose this inventory as model tools.',
  controllerFiles:files.length,mutationRoutes:workflows.length,moduleCounts:modules,workflows,
},null,2)+'\n');
console.log(JSON.stringify({controllerFiles:files.length,mutationRoutes:workflows.length,modules:Object.keys(modules).length}));
