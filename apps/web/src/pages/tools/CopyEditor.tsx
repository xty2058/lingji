import s from './Tools.module.css';
import { editLine, sourceLabel, type DraftCopy, type CopySection } from './copy-source';

export function CopyEditor({copy,onChange,onCheck}:{copy:DraftCopy;onChange:(copy:DraftCopy)=>void;onCheck:()=>void}) {
  const sections = copy.sections;
  function update(i:number,section:CopySection) {
    onChange({...copy,sections:sections.map((old,j) => i===j ? section : old)});
  }
  function move(i:number,offset:number) {
    const next = sections.slice();
    [next[i],next[i+offset]] = [next[i+offset],next[i]];
    onChange({...copy,sections:next});
  }
  const emptyLine = () => ({text:'',source:[],edited:true,warnings:[]});
  return <div className={s.copyEditor} onBlur={e=>{if (e.target instanceof HTMLInputElement) onCheck();}}>
    {sections.map((section,i) => <fieldset key={i}>
      <legend>第 {i+1} 段</legend>
      <label>标题<input value={section.title} onChange={e => update(i,{...section,title:e.target.value})}/></label>
      {section.lines.map((line,j) => <div key={j}>
        <label>正文 {j+1}<input value={line.text} aria-invalid={!!line.warnings.length}
          style={line.warnings.length ? {borderColor:'#b42318'} : undefined}
          onChange={e => update(i,{...section,lines:section.lines.map((old,k) => k===j ? editLine(old,e.target.value) : old)})}/></label>
        <small title={line.edited ? undefined : line.source.map(n=>copy.facts.find(f=>f.index===n)?.text).join('；')}>{sourceLabel(line)}</small>
        {line.warnings.map(w => <small key={w} style={{color:'#b42318'}}>{w}</small>)}
        <button disabled={section.lines.length===1} onClick={()=>update(i,{...section,lines:section.lines.filter((_,k)=>k!==j)})}>删除句子</button>
      </div>)}
      <button disabled={section.lines.length>=6} onClick={()=>update(i,{...section,lines:[...section.lines,emptyLine()]})}>添加句子</button>
      <button disabled={!i} onClick={()=>move(i,-1)}>上移</button>
      <button disabled={i===sections.length-1} onClick={()=>move(i,1)}>下移</button>
      <button onClick={()=>onChange({...copy,sections:sections.filter((_,j)=>j!==i)})}>删除段落</button>
    </fieldset>)}
    <button disabled={sections.length>=18} onClick={()=>onChange({...copy,sections:[...sections,{title:'',lines:[emptyLine()]}]})}>添加段落</button>
  </div>;
}
