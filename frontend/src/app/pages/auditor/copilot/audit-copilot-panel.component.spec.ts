import { Subject, of } from 'rxjs';
import { AuditCopilotPanelComponent } from './audit-copilot-panel.component';

function setup() {
  const request=new Subject<any>();
  const api={suggestChecklist:vi.fn(()=>request),decide:vi.fn(()=>of({applied:true})),decideMany:vi.fn()};
  const c=new AuditCopilotPanelComponent(api as any,{error:vi.fn(),success:vi.fn()} as any,{markForCheck:vi.fn()} as any);
  c.auditId='test-audit';return {c,api,request};
}
describe('AI draft scope and human review',()=>{
  it('discloses a partial fallback when only some points have AI drafts',()=>{
    const t=setup();t.c.meta={model:'test',aiEnabled:true,aiFailed:true,skippedDecided:0};
    expect(t.c.metaLine).toContain('rule-based');
  });
  it('passes the offline brief and does not save decisions when generating',()=>{
    const t=setup();t.c.mode='OFFLINE';t.c.brief='Emergency exit inspected';t.c.suggest();
    expect(t.api.suggestChecklist).toHaveBeenCalledWith('test-audit',{mode:'OFFLINE',brief:'Emergency exit inspected'});
    t.request.next({model:'test',aiEnabled:true,skippedDecided:0,suggestions:[]});
    expect(t.api.decide).not.toHaveBeenCalled();t.c.ngOnDestroy();
  });
  it('requires remarks for an offline draft and refuses actions on a locked audit',()=>{
    const t=setup();t.c.mode='OFFLINE';t.c.suggest();expect(t.api.suggestChecklist).not.toHaveBeenCalled();
    t.c.brief='Brief';t.c.canEdit=false;t.c.suggest();expect(t.api.suggestChecklist).not.toHaveBeenCalled();
  });
  it('discards drafts and late responses when switching audits',()=>{
    const t=setup();t.c.suggest();t.c.auditId='another-test-audit';t.c.ngOnChanges({auditId:{firstChange:false}} as any);
    t.request.next({model:'stale',aiEnabled:true,skippedDecided:0,suggestions:[{id:'wrong-audit'}]});
    expect(t.c.rows).toEqual([]);expect(t.c.meta).toBeNull();expect(t.c.loading).toBe(false);
  });
  it('does not act on an old row after mode changes',()=>{
    const t=setup();const row={id:'old',status:'NON_COMPLIED',remarks:'Reviewed evidence',reason:'Reviewed evidence'} as any;
    t.c.rows=[row];t.c.ngOnChanges({mode:{firstChange:false}} as any);t.c.decide(row,'ACCEPT');expect(t.api.decide).not.toHaveBeenCalled();
  });
});
