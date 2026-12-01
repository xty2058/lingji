import type { Context } from '@deepseek-ai/cordis'
export const name = 'lingji-server-tool-audit'
export const inject = ['tools']
export function apply(ctx: Context) {
  function audit(scope?: any) {
    const names = ctx.tools.definitions(scope).map(t => t.name).sort()
    const expected = ['adjust_live_clip', 'create_live_clips', 'create_product_detail', 'create_product_video', 'get_task_detail', 'request_detail_edit', 'use_material_tool']
    const exact = JSON.stringify(names) === JSON.stringify(expected)
    console.log('LINGJI_TOOL_AUDIT ' + JSON.stringify({ scope: scope ? 'agent' : 'global', names, exact, forbidden: ['bash', 'read', 'write', 'edit', 'apply_patch', 'subagent'].map(name => ({name, available: !!ctx.tools.get(name, scope)})) }))
    if (!exact) throw new Error('Unexpected tools registered')
  }
  void Promise.resolve(ctx.get('loader')?.await()).then(() => audit())
  ctx.on('agent/created', async ({agent}) => { audit(agent) })
}
