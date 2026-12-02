#!/usr/bin/env python3
"""按 PLAN 0.4 的解析规则，把一个版本的 PLAN 还原成完整文本。
用法：resolve_plan.py [PLAN.md 路径]   输出完整文本到 stdout；解析失败以非零退出。
引用行格式：`- §a–§b ＝ v<前一版本> §a–§b`（单节 `§x ＝ …`），删除 `§x ＝ ∅`。
"""
import re,sys,os,hashlib
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from plan_blocks import split
ARCH=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
nz=lambda s:s.rstrip('\n')
REF=re.compile(r'^- (?:(§(?P<a>[^ –]+)(?:–§(?P<b>[^ ]+))?) ＝ v(?P<v>[\d.]+(?:-[\w.]+)? )?§(?P<c>[^ –]+)(?:–§(?P<d>[^ ]+))?|(§(?P<e>[^ ]+) ＝ ∅)|(§(?P<f>[^ ]+) 独立文字))\s*$')
VERSIONED_SECTION_REF = re.compile(
    r'(?<![A-Za-z0-9_])v[0-9]+\.[0-9]+\.[0-9]+'
    r'(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?[ \t]*§[ \t]*[^\s§]+'
)

def load(path):
    t=open(path,encoding='utf-8').read()
    first,rest=t.split('\n',1)
    return first,rest
def resolve(path,seen=()):
    first,rest=load(path)
    if '## 章节清单' not in rest:      # 完整文本（旧版）
        return rest.lstrip('\n')
    m=re.search(r'前一版本：(?:v)?(\d+\.\d+\.\d+)',rest); assert m,'缺少前一版本'
    prev=m.group(1)
    prev_path=os.path.join(ARCH,f'PLAN-v{prev}.md')
    prev_text=resolve(prev_path)
    pblocks=split(prev_text); pkeys=[k for k,_,_ in pblocks]; pmap={k:b for k,_,b in pblocks}
    blocks=split(rest)
    own={}
    for k,h,b in blocks:
        if k in ('head','章节清单'): continue
        own['head' if k=='文首说明' else k]=b
    toc=[b for k,h,b in blocks if k=='章节清单'][0]
    out=[]
    for line in toc.split('\n'):
        m=REF.match(line)
        if not m: continue
        g=m.groupdict()
        if g['e']: continue
        if g['f']:
            if g['f']=='文首说明':
                out.append(own.pop('head').split('\n',1)[1])
            else:
                out.append(own.pop(g['f']))
            continue
        a,b_=g['a'],g['b'] or g['a']; c,d=g['c'],g['d'] or g['c']
        if g['v'] and g['v'].strip()!=prev: raise SystemExit(f'引用 v{g["v"].strip()} 不是前一版本 {prev}')
        ia,ib=pkeys.index(c),pkeys.index(d)
        if ia>ib: raise SystemExit(f'引用范围倒置 {c}–{d}')
        if a!=c or (b_!=d and g['b']): pass
        for k in pkeys[ia:ib+1]: out.append(pmap[k])
    if own: raise SystemExit('未被章节清单登记的独立文字：'+','.join(own))
    return '\n\n'.join(nz(b) for b in out)+'\n'
if __name__=='__main__':
    p=sys.argv[1] if len(sys.argv)>1 else 'PLAN.md'
    txt=resolve(p)
    ref=VERSIONED_SECTION_REF.search(txt)
    if ref:
        line=txt.count('\n',0,ref.start())+1
        raise SystemExit(f'{p}:{line}: UNRESOLVED_SECTION_REFERENCE: {ref.group()}')
    sys.stdout.write(txt)
