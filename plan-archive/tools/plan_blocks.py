"""PLAN 分块与解析工具：按 ## / ### 标题切块，键是标题里的节号。"""
import re
H=re.compile(r'^(#{2,3}) (\S+)')
def key_of(level,tok):
    t=tok.rstrip('.')
    return t
def split(text):
    """返回 [(key, heading_line, block_text)]；第一块（标题之前）键为 'head'。"""
    L=text.split('\n'); out=[]; cur=['head',None,[]]
    for l in L:
        m=H.match(l)
        if m:
            out.append(cur); cur=[None,l,[l]]
            tok=m.group(2)
            cur[0]=tok.rstrip('.').rstrip('、') if re.match(r'^\d',tok) else l[3:].split(' ')[0]
        else: cur[2].append(l)
    out.append(cur)
    return [(k,h,'\n'.join(b)) for k,h,b in out]
