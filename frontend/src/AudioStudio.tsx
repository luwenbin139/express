import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import VoicePicker, { useClones } from './VoicePicker';
import { audioProfiles, localSpeech } from '../../media-models.mjs';
import ModelGuide from './ModelGuide';
import { useModelCatalog } from './useModelCatalog';
import { makeSrt } from './subtitles.mjs';
import RealtimeSession from './RealtimeSession';
import './audio-studio.css';

const modes = {
  speech: ['文字配音', '生成配音', '试听配音', '写下台词并选择音色，生成后可试听和下载。'],
  transcribe: ['语音转写', '开始转写', '转写结果', '上传一段录音，获取文字和 SRT 字幕。'],
  chat: ['音频问答', '发送问题', '模型回答', '上传录音，针对其中的内容提问。'],
  realtime: ['实时对话', '连接会话', '对话记录', '连接后，点击开始说话才会打开麦克风。'],
};
type Mode = keyof typeof modes;
type Result = {
  model: string;
  trace: string;
  audio?: Blob;
  text: string;
  segments: { start: number; end: number; text: string }[];
  duration: number;
  label: string;
};

function useBlobUrl(blob?: Blob) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!blob) {
      setUrl('');
      return;
    }
    const value = URL.createObjectURL(blob);
    setUrl(value);
    return () => URL.revokeObjectURL(value);
  }, [blob]);
  return url;
}

function Download({ text, name }: { text: string; name: string }) {
  const url = useBlobUrl(useMemo(() => new Blob([text], { type: 'text/plain;charset=utf-8' }), [text]));
  return (
    <a href={url} download={name}>
      下载 {name.split('.').pop()?.toUpperCase()}
    </a>
  );
}

function Wave({ busy }: { busy: boolean }) {
  return (
    <svg viewBox="0 0 396 104" aria-hidden="true" className={'voice-wave' + (busy ? ' is-busy' : '')}>
      {Array.from({ length: 65 }, (_, i) => {
        const height =
          4 + Math.abs(Math.sin(i * 0.49) * Math.cos(i * 0.15) * Math.sin((Math.PI * i) / 64)) * 94;
        return (
          <rect
            key={i}
            x={4 + 6 * i}
            y={52 - height / 2}
            width="3"
            height={height}
            rx="1.5"
            style={{ animationDelay: -i * 0.09 + 's' }}
            fill={i > 38 ? '#dcaf53' : '#69c6ae'}
          />
        );
      })}
    </svg>
  );
}

function Output({ result, mode, busy }: { result?: Result; mode: Mode; busy: boolean }) {
  const url = useBlobUrl(result?.audio);
  const [copied, setCopied] = useState('');
  const srt = useMemo(
    () => mode === 'transcribe' && result && makeSrt(result.text, result.segments, result.duration),
    [mode, result],
  );
  async function copy() {
    try {
      await navigator.clipboard.writeText(result!.text);
      setCopied('已复制');
    } catch {
      setCopied('请选中文字手动复制');
    }
  }
  return (
    <section className="voice-panel voice-output" aria-live="polite">
      <h2>{modes[mode][2]}</h2>
      {(!result || result.audio || busy) && (
        <div className="voice-scene">
          <Wave busy={busy} />
          <strong>{busy ? '正在处理，请稍候…' : result ? '配音完成' : modes[mode][3]}</strong>
        </div>
      )}
      {result && !busy && (
        <>
          <div className="voice-caption">
            本次结果 · {result.model} · {result.label}
          </div>
          {result.audio && url && <audio controls src={url} aria-label="配音试听" />}
          {result.text && <div className="voice-text">{result.text}</div>}
          <div className="voice-actions">
            {result.audio ? (
              <a href={url} download={result.model + (result.audio.type === 'audio/wav' ? '.wav' : '.mp3')}>
                下载配音
              </a>
            ) : (
              <>
                <button type="button" onClick={copy}>
                  {copied || '复制文字'}
                </button>
                <Download text={result.text} name={modes[mode][2] + '.txt'} />
                {srt && <Download text={srt} name="字幕.srt" />}
              </>
            )}
          </div>
          {mode === 'transcribe' && (
            <small>
              {result.segments.length
                ? '字幕使用模型返回的时间戳。'
                : srt
                  ? '估算时间轴 · 模型未返回时间戳，字幕已按录音时长和句长分配，请校对。'
                  : '无法读取音频时长，暂时只能导出文字。'}
            </small>
          )}
          <small>离开工作台前请保存结果。{result.trace && '请求编号 ' + result.trace}</small>
        </>
      )}
    </section>
  );
}

export default function AudioStudio() {
  const { models, status, modelError, reloadModels } = useModelCatalog('audio');
  const available = [...audioProfiles.filter((p) => models.includes(p.id)), localSpeech];
  const clones = useClones();
  const [active, setActive] = useState<Mode>('speech');
  const mode = available.some((p) => p.mode === active) ? active : (available[0]?.mode as Mode) || active;
  const choices = available.filter((p) => p.mode === mode);
  const [chosen, setChosen] = useState<Partial<Record<Mode, string>>>({});
  const profile = choices.find((p) => p.id === chosen[mode]) || choices[0];
  const [selected, setSelected] = useState<Record<string, string>>({});
  const local = profile.id === localSpeech.id;
  const voices: string[][] = profile.voices || [];
  const voice = selected[profile.id] || '';
  const clone = clones.list.find((v) => v.id === voice);
  const selectedVoice = clone
    ? [clone.id, clone.name]
    : voices.find(([id]) => id === voice) || (mode === 'speech' && !local ? voices[0] : ['', '']);
  function selectVoice(id: string) {
    const useLocal = mode === 'speech' && Boolean(id) && !voices.some(([value]) => value === id);
    const target = useLocal ? localSpeech.id : profile.id;
    if (useLocal) setChosen((prev) => ({ ...prev, speech: target }));
    setSelected((prev) => ({ ...prev, [target]: id }));
    setError('');
  }
  const [script, setScript] = useState('');
  const [question, setQuestion] = useState('');
  const [file, setFile] = useState<File>();
  const source = useBlobUrl(file);
  const [duration, setDuration] = useState(0);
  const [results, setResults] = useState<Partial<Record<Mode, Result>>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const input = mode === 'speech' ? script : question;
  const needsFile = mode === 'transcribe' || mode === 'chat';
  const valid =
    profile && (!local || clone) && (!needsFile || file) && (mode === 'transcribe' || input.trim());
  useEffect(() => {
    const previous = document.title;
    document.title = '语音工作台 · AI Studio';
    return () => {
      document.title = previous;
      request.current?.abort();
    };
  }, []);

  function chooseFile(value?: File) {
    if (!value) return;
    setError('');
    setFile(undefined);
    setDuration(0);
    if (!/\.(wav|mp3)$/i.test(value.name) || value.size > 20 * 1024 * 1024 || !value.size) {
      setError('请选择不超过 20 MB 的 WAV 或 MP3 文件。');
      return;
    }
    setFile(value);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (mode === 'realtime' || !valid || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    const body = new FormData();
    body.set('model', profile.id);
    if (mode !== 'transcribe') body.set('input', input.trim());
    if (mode === 'speech') body.set('voice', selectedVoice[0]);
    if (needsFile && file) body.set('file', file);
    let trace = '';
    try {
      const response = await fetch('/api/audio/' + mode, { method: 'POST', body, signal: controller.signal });
      trace = response.headers.get('X-Request-ID') || '';
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        throw new Error(detail?.message || '请求失败，HTTP ' + response.status);
      }
      const result: Result = {
        model: profile.id,
        trace,
        duration,
        label: file?.name || '',
        text: '',
        segments: [],
      };
      if (mode === 'speech') {
        result.audio = await response.blob();
        result.label = selectedVoice[1];
        if (local) result.model = 'ZipVoice · 本机克隆';
        result.text = input.trim();
      } else {
        const data = await response.json();
        result.text = data.text;
        result.segments = data.segments;
      }
      setResults((prev) => ({ ...prev, [mode]: result }));
    } catch (reason) {
      if (controller.signal.aborted) return;
      const detail =
        reason instanceof Error && !(reason instanceof TypeError)
          ? reason.message
          : local
            ? '配音中断，请检查本机服务。'
            : '请求中断，请先核对使用日志，避免重复付费。';
      setError(detail + (trace ? ' · 请求编号 ' + trace : ''));
    } finally {
      request.current = null;
      setBusy(false);
    }
  }

  const modelField = (
    <>
      <label>
        语音模型
        <select
          aria-describedby="voice-model-guide"
          value={profile?.id || ''}
          disabled={busy || !profile}
          onChange={(e) => {
            setChosen({ ...chosen, [mode]: e.target.value });
            setError('');
          }}
        >
          {choices.map((p) => (
            <option key={p.id} value={p.id}>
              {p.id === localSpeech.id ? 'ZipVoice · 本机克隆' : p.id}
            </option>
          ))}
        </select>
      </label>
      {profile && <ModelGuide model={profile.id} id="voice-model-guide" context="audio" />}
    </>
  );
  return (
    <main className="voice-studio">
      <header className="voice-head">
        <h1>语音工作台</h1>
        <span>
          {status === 'loading' ? '正在加载模型…' : available.length - 1 + ' 个网关模型 · 1 个本机模型'}
        </span>
      </header>
      <div className="voice-modes" role="group" aria-label="语音功能">
        {(Object.keys(modes) as Mode[]).map((key) => {
          const count = available.filter((p) => p.mode === key).length;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={key === mode}
              disabled={busy || !count}
              onClick={() => {
                setActive(key);
                setError('');
              }}
            >
              {modes[key][0]} <span>{count}</span>
            </button>
          );
        })}
      </div>
      {modelError && (
        <div role="alert" className="voice-error">
          {modelError}。仍可使用本机声音克隆。 <button onClick={reloadModels}>重新加载</button>
        </div>
      )}
      {profile && (
        <div className="voice-grid">
          {mode === 'realtime' ? (
            <RealtimeSession
              key={profile.id}
              model={profile.id}
              rate={profile.sampleRate!}
              voice={selectedVoice[0]}
              cloned={Boolean(clone)}
            >
              {(connected) => (
                <>
                  {modelField}
                  <VoicePicker
                    realtime
                    local={false}
                    clones={clones}
                    presets={voices}
                    selected={selectedVoice[0]}
                    onChange={selectVoice}
                    disabled={connected}
                  />
                </>
              )}
            </RealtimeSession>
          ) : (
            <>
              <form
                className="voice-panel"
                onSubmit={submit}
                onFocus={() => {
                  // A late catalog response must not switch an in-progress local script to a paid model.
                  if (local && chosen.speech !== localSpeech.id)
                    setChosen((prev) => ({ ...prev, speech: localSpeech.id }));
                }}
              >
                <h2>{modes[mode][0]}</h2>
                {modelField}
                {mode === 'speech' ? (
                  <VoicePicker
                    key={profile.id}
                    local={local}
                    clones={clones}
                    presets={voices}
                    selected={selectedVoice[0]}
                    onChange={selectVoice}
                    disabled={busy}
                  />
                ) : (
                  <>
                    <label className="voice-upload">
                      {file ? file.name : '选择音频文件'}
                      <small>WAV / MP3 · 最大 20 MB</small>
                      <input
                        type="file"
                        accept=".mp3,.wav"
                        aria-label="选择音频文件"
                        disabled={busy}
                        onChange={(e) => {
                          chooseFile(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    {source && (
                      <audio
                        key={source}
                        controls
                        preload="metadata"
                        aria-label="录音预览"
                        src={source}
                        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
                      />
                    )}
                  </>
                )}
                {mode !== 'transcribe' && (
                  <label>
                    <span>
                      {mode === 'speech' ? '配音文字' : '关于录音的问题'} <small>{input.length} / 1000</small>
                    </span>
                    <textarea
                      rows={5}
                      disabled={busy}
                      maxLength={1000}
                      value={input}
                      onChange={(e) => (mode === 'speech' ? setScript : setQuestion)(e.target.value)}
                      placeholder={
                        mode === 'speech'
                          ? '输入希望朗读的文字，使用标点控制停顿。'
                          : '例如，录音中提到了哪些安排？'
                      }
                    />
                  </label>
                )}
                {error && (
                  <div role="alert" className="voice-error">
                    {error}
                  </div>
                )}
                <button type="submit" className="voice-primary" disabled={!valid || busy}>
                  {busy ? '正在处理…' : modes[mode][1]}
                </button>
                <small>
                  {local ? '使用选中的本机音色朗读，无网关费用。' : '提交后由所选模型处理，按网关用量计费。'}
                </small>
              </form>
              <Output mode={mode} busy={busy} result={results[mode]} key={mode + String(busy)} />
            </>
          )}
        </div>
      )}
    </main>
  );
}
