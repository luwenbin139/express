import { modelGuide } from './model-guide.mjs';
import './model-guide.css';

type Context = 'image' | 'video' | 'audio' | 'editor' | 'portrait' | 'tool';

export default function ModelGuide({ model, context, id }: { model: string; context: Context; id: string }) {
  const info = modelGuide(model, context);
  if (!info) return null;
  return (
    <div id={id} className={'model-guide model-guide-' + context} aria-live="polite" aria-atomic="true">
      <div className="model-guide-title">
        <span>{context === 'tool' ? '辅助模型' : context === 'video' ? '当前视频模型' : '当前模型'}</span>
        <strong>{context === 'tool' || context === 'portrait' ? model : info.name}</strong>
        {context === 'video' && info.name !== model && <span>{model}</span>}
      </div>
      <div className="model-guide-summary">{info.summary}</div>
      {info.specs && <div className="model-guide-specs">{info.specs}</div>}
    </div>
  );
}
