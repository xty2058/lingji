import { canQuery } from './providers.ts';
import { label } from '../metrics/registry.ts';
import { names, type Run } from './types.ts';
export function viewRun(run: Run) {
  const { id, tool, status, mock, params, createdAt, updatedAt, error, result } = run;
  const base = '/bff/tools/runs/' + id;
  const chat = status === "draft" ? "?chat=" + encodeURIComponent(run.chatId ?? "") : "";
  const urls = (group: string, i: number) => ({
    url: `${base}/${group}/${i}${chat}`,
    thumbUrl: `${base}/${group}/${i}/thumb${chat}`,
  });
  return {
    versionLabel: label(run), id, note: run.note,
    tool,
    status,
    mock,
    params,
    createdAt,
    updatedAt,
    error,
    result, checkBillingNote: run.checkBillingNote,
    ...(status === 'draft' ? { missingInputs: Math.max(0, (['try-on','image-test'].includes(tool) ? 2 : 1) - run.inputs.length) } : {}),
    ...(['pose-variation','garment-detail'].includes(tool) ? { items: run.jobs.map(job => ({
      label: job.label, status: job.done ? (job.failure ? 'failed' : 'succeeded') : !job.started || (status === 'running' && !job.message) ? 'pending' : canQuery(run, job) ? 'interrupted' : 'uncertain',
      message: job.message ?? job.failure,
    })) } : {}),
    inputs: run.inputs.map((_, i) => urls('inputs', i)),
    outputs: run.outputs.map((f, i) => ({
      ...urls('outputs', i),
      kind: f.mime.startsWith('video/') ? 'video' : 'image',
      label: f.label,
      downloadUrl: base + '/outputs/' + i + '?download=1',
    })),
  };
}
export function viewToolAssets(runs: Run[]) {
  return runs
    .filter(r => r.outputs.length > 0)
    .map((r) => {
      const { id, tool, status, mock, createdAt, updatedAt, inputs, outputs } = viewRun(r);
      const images = outputs.flatMap((o, index) =>
        o.kind === 'image'
          ? [
              {
                index,
                title: o.label || names[tool],
                url: o.url,
                thumbUrl: o.thumbUrl,
                downloadName: r.outputs[index].file,
                passed: null,
                deliveryReady: false,
              },
            ]
          : [],
      );
      return {
        versionLabel: label(r), id,
        chatId: r.chatId ?? null,
        type: 'tool',
        toolId: tool,
        productName: names[tool],
        status,
        mock,
        createdAt,
        updatedAt,
        pageCount: images.length,
        images,
        sources: inputs.map((s, index) => ({ ...s, index })),
        longImageUrl: null,
        zipUrl: null,
        videos: outputs.flatMap((o, index) =>
          o.kind === 'video'
            ? [
                {
                  index,
                  deliveryReady: false,
                  url: o.url,
                  downloadUrl: o.downloadUrl,
                  durationSec: r.params.duration,
                  ratio: null,
                  title: names[tool],
                },
              ]
            : [],
        ),
      };
    });
}
