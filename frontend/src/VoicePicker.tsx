import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { FormEvent } from 'react';
import { localSpeech } from '../../media-models.mjs';

type Clone = { id: string; name: string; duration: number };
export function useClones() {
  const [list, setList] = useState<Clone[]>([]);
  const [installed, setInstalled] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/audio/voices', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!controller.signal.aborted) {
          setList(data.voices);
          setInstalled(data.installed);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('无法读取本机音色，请刷新页面。');
      });
    return () => controller.abort();
  }, []);
  function add(voice: Clone) {
    setInstalled(true);
    setList((prev) => [voice, ...prev]);
  }
  async function remove(id: string) {
    const response = await fetch('/api/audio/voices/' + encodeURIComponent(id), { method: 'DELETE' });
    if (!response.ok && response.status !== 404) throw new Error();
    setList((prev) => prev.filter((v) => v.id !== id));
  }
  return { list, installed, error, add, remove };
}

const reading = '早上好，今天的阳光很温暖。我们沿着河边慢慢走，听听风声，也听听小鸟唱歌。';
async function decode(file: Blob) {
  if (!file.size || file.size > 10 * 1024 * 1024) throw new Error('录音不能为空，文件最大 10 MB。');
  const decoder = new OfflineAudioContext(1, 1, localSpeech.sampleRate);
  const decoded = await decoder.decodeAudioData(await file.arrayBuffer()).catch(() => {
    throw new Error('无法解码录音，请选择 WAV 或 MP3 文件。');
  });
  if (decoded.duration < 3 || decoded.duration > 15)
    throw new Error('录音长 ' + decoded.duration.toFixed(1) + ' 秒，请使用 3～15 秒的录音。');
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
  const pcm = new Int16Array(decoded.length);
  for (let i = 0; i < pcm.length; i++) {
    let sample = 0;
    for (const channel of channels) sample += channel[i];
    pcm[i] = Math.round(Math.max(-1, Math.min(1, sample / channels.length)) * 32767);
  }
  return new Blob([pcm], { type: 'application/octet-stream' });
}

function CloneDialog({
  installed,
  onSave,
  onClose,
}: {
  installed: boolean;
  onSave: (item: Clone) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const current = useRef<MediaRecorder | null>(null);
  const [opening, setOpening] = useState(false);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [name, setName] = useState('');
  const [transcript, setTranscript] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const [file, setFile] = useState<Blob>();
  const [url, setUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      element.close();
      const recorder = current.current;
      current.current = null;
      recorder?.stream.getTracks().forEach((track) => track.stop());
    };
  }, []);
  useEffect(() => {
    if (!file) return;
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => setSeconds((v) => v + 1), 1000);
    return () => window.clearInterval(timer);
  }, [recording]);
  async function record() {
    if (current.current) {
      if (current.current.state === 'recording') current.current.stop();
      return;
    }
    setError('');
    let mic: MediaStream | undefined;
    try {
      setOpening(true);
      mic = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (!dialog.current?.open || current.current) {
        mic.getTracks().forEach((t) => t.stop());
        return;
      }
      const recorder = new MediaRecorder(mic);
      current.current = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      recorder.onstop = () => {
        recorder.stream.getTracks().forEach((track) => track.stop());
        if (current.current !== recorder) return;
        current.current = null;
        setRecording(false);
        setFile(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.start();
      setFile(undefined);
      setSeconds(0);
      setRecording(true);
      window.setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, 14000);
    } catch {
      mic?.getTracks().forEach((t) => t.stop());
      current.current = null;
      setError('无法使用麦克风，请检查权限或选择本地录音。');
    } finally {
      setOpening(false);
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!file || !authorized || saving || recording || opening) return;
    setSaving(true);
    setError('');
    try {
      const body = new FormData();
      body.set('name', name.trim());
      body.set('transcript', transcript.trim());
      body.set('consent', 'yes');
      body.set('file', await decode(file), 'reference.pcm');
      const res = await fetch('/api/audio/voices', { method: 'POST', body });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || '保存失败，请重试。');
      onSave(data);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '本机音色保存失败，请检查服务。');
    } finally {
      setSaving(false);
    }
  }
  return createPortal(
    <dialog
      className="clone-dialog"
      ref={dialog}
      aria-labelledby="clone-heading"
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) onClose();
      }}
    >
      <form className="voice-panel" onSubmit={save}>
        <div className="voice-row">
          <h2 id="clone-heading">克隆声音</h2>
          <button type="button" className="voice-link" disabled={saving} onClick={onClose}>
            关闭
          </button>
        </div>
        <small>用 3～15 秒清晰的单人录音创建音色。录音和原文保存在本机，可用于文字配音和实时对话。</small>
        <label>
          音色名称
          <input
            required
            value={name}
            disabled={saving}
            maxLength={32}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如，我的旁白"
          />
        </label>
        <div className="clone-source">
          <button
            type="button"
            disabled={saving || opening}
            onClick={record}
            className={recording ? 'is-live' : ''}
          >
            {opening ? '等待麦克风权限…' : recording ? '停止录音 · ' + seconds + ' 秒' : '开始录音'}
          </button>
          <label className="voice-upload">
            选择录音文件
            <input
              type="file"
              aria-label="选择克隆录音"
              disabled={saving || recording || opening}
              accept=".wav,.mp3,.m4a,audio/wav,audio/mpeg,audio/mp4"
              onChange={(e) => {
                const choice = e.target.files?.[0];
                if (choice) {
                  setFile(choice);
                  setError('');
                }
                e.target.value = '';
              }}
            />
          </label>
        </div>
        {file && url ? (
          <audio controls src={url} aria-label="试听参考录音" />
        ) : (
          <small>
            {recording
              ? '14 秒后自动结束，请按自然语速朗读。'
              : '可选择 WAV、MP3 或 M4A，最大 10 MB。请避开背景音乐和回声。'}
          </small>
        )}
        <label>
          <span>
            录音原文
            <button
              type="button"
              className="voice-link"
              disabled={saving}
              onClick={() => setTranscript(reading)}
            >
              填入示例朗读稿
            </button>
          </span>
          <textarea
            value={transcript}
            required
            maxLength={300}
            rows={3}
            disabled={saving}
            onChange={(e) => setTranscript(e.target.value)}
            placeholder="逐字填写录音里说的话。也可以先填入示例稿，再照着录制。"
          />
        </label>
        <label className="clone-consent">
          <input
            type="checkbox"
            disabled={saving}
            checked={authorized}
            onChange={(e) => setAuthorized(e.target.checked)}
          />
          这是我的声音，或我已获得本人授权用于声音克隆。
        </label>
        {error && (
          <div className="voice-error" role="alert">
            {error}
          </div>
        )}
        <button
          className="voice-primary"
          disabled={
            saving || !authorized || !file || !name.trim() || !transcript.trim() || recording || opening
          }
        >
          {saving ? (installed ? '正在保存…' : '正在准备本机模型…') : '保存并使用音色'}
        </button>
        <small>
          {installed
            ? 'ZipVoice 已在本机就绪，不消耗网关额度。'
            : '首次使用需下载约 156 MB 的 ZipVoice 模型文件。'}
        </small>
      </form>
    </dialog>,
    document.body,
  );
}

function ClonePreview({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      controller.current?.abort();
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );

  async function preview() {
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError('');
    try {
      const body = new FormData();
      body.set('model', localSpeech.id);
      body.set('voice', id);
      body.set('input', '你好，很高兴和你聊天。今天想聊点什么呢？');
      const response = await fetch('/api/audio/speech', { method: 'POST', body, signal: request.signal });
      if (!response.ok) throw new Error((await response.json()).message);
      const audio = await response.blob();
      if (!request.signal.aborted) setUrl(URL.createObjectURL(audio));
    } catch (reason) {
      if (!request.signal.aborted)
        setError(
          reason instanceof Error && !(reason instanceof TypeError)
            ? reason.message
            : '试听失败，请检查本机服务。',
        );
    } finally {
      setBusy(false);
    }
  }
  if (url) return <audio aria-label="克隆音色试听" controls autoPlay src={url} />;
  return (
    <>
      <button type="button" className="voice-link" disabled={busy} onClick={preview}>
        {busy ? '正在本机合成…' : '试听克隆'}
      </button>
      {error && (
        <div className="voice-error" role="alert">
          {error}
        </div>
      )}
    </>
  );
}

type Props = {
  clones: ReturnType<typeof useClones>;
  presets: string[][];
  selected: string;
  onChange: (id: string) => void;
  disabled: boolean;
  local: boolean;
  realtime?: boolean;
};
export default function VoicePicker({
  clones,
  presets,
  selected,
  onChange,
  disabled,
  local,
  realtime,
}: Props) {
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const query = search.trim().toLowerCase();
  const matches = presets.filter((row) => row.join(' ').toLowerCase().includes(query));
  const chosen = clones.list.find((v) => v.id === selected);
  const pinned = presets.find((v) => v[0] === selected && !matches.includes(v));
  const dialog = open && (
    <CloneDialog
      installed={clones.installed}
      onClose={() => setOpen(false)}
      onSave={(item) => {
        clones.add(item);
        onChange(item.id);
        setOpen(false);
      }}
    />
  );
  async function remove() {
    if (!chosen || !window.confirm('删除“' + chosen.name + '”和对应的本机参考录音、原文？此操作无法撤销。'))
      return;
    try {
      await clones.remove(chosen.id);
      onChange('');
      setError('');
    } catch {
      setError('删除失败，请刷新重试。');
    }
  }
  return (
    <div className="voice-picker">
      <div className="voice-row">
        <strong>
          {realtime ? '回复音色' : '配音音色'}{' '}
          {presets.length > 0 && (
            <small>
              {query ? matches.length + ' / ' : ''}
              {presets.length} 个预设
            </small>
          )}
        </strong>
        <button type="button" className="voice-link" disabled={disabled} onClick={() => setOpen(true)}>
          ＋ 克隆声音
        </button>
      </div>
      {presets.length > 10 && (
        <input
          type="search"
          aria-label="搜索音色"
          placeholder="搜索名称、语种、风格或音色 ID"
          disabled={disabled}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (query && matches.length && !e.nativeEvent.isComposing) {
              onChange(matches[0][0]);
              setSearch('');
            }
          }}
        />
      )}
      {query && matches.length > 0 && (
        <div className="voice-matches">
          {matches.slice(0, 4).map(([id, name, hint]) => (
            <button
              key={id}
              type="button"
              disabled={disabled}
              onClick={() => {
                onChange(id);
                setSearch('');
              }}
            >
              {name} · {hint}
            </button>
          ))}
        </div>
      )}
      {!matches.length && query && <small role="status">没有匹配的预设，保留当前音色。</small>}
      <select
        aria-label={realtime ? '回复音色' : '音色'}
        disabled={disabled || (!presets.length && !clones.list.length)}
        value={selected}
        onChange={(e) => {
          setSearch('');
          onChange(e.target.value);
        }}
      >
        {realtime && <option value="">模型默认音色</option>}
        {local && !chosen && (
          <option value="" disabled>
            {clones.list.length ? '请选择本机音色' : '请先克隆声音'}
          </option>
        )}
        {clones.list.length > 0 && (
          <optgroup label="我的克隆音色 · 本机">
            {clones.list.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} · {v.duration.toFixed(1)} 秒
              </option>
            ))}
          </optgroup>
        )}
        {pinned && <option value={pinned[0]}>当前 · {pinned[1]}</option>}
        {matches.length > 0 && (
          <optgroup label="预设音色">
            {matches.map(([id, name, hint]) => (
              <option key={id} value={id}>
                {name}
                {hint ? ' · ' + hint : ''}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {chosen && (
        <div className="voice-row">
          <small>ZipVoice · 本机克隆</small>
          <button type="button" disabled={disabled} className="voice-link danger" onClick={remove}>
            删除音色
          </button>
        </div>
      )}
      {realtime && chosen && !disabled && <ClonePreview key={chosen.id} id={chosen.id} />}
      {realtime && chosen && (
        <small>
          实时模型接收麦克风语音并回答，ZipVoice 收到回复文字后在本机朗读。会多等几秒，参考录音不发送到网关。
        </small>
      )}
      {realtime && disabled && <small>断开会话后可更换音色。</small>}
      {(error || clones.error) && (
        <div role="alert" className="voice-error">
          {error || clones.error}
        </div>
      )}
      {dialog}
    </div>
  );
}
