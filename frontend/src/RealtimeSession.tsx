import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

type Stage =
  'idle' | 'connecting' | 'ready' | 'opening' | 'recording' | 'waiting' | 'synthesizing' | 'playing';
const labels: Record<Stage, string> = {
  idle: '连接会话',
  connecting: '正在连接…',
  ready: '开始说话',
  opening: '等待麦克风权限…',
  recording: '结束并发送',
  waiting: '等待回答…',
  synthesizing: '正在用克隆声音合成…',
  playing: '正在播放…',
};

type Session = {
  context: AudioContext;
  socket?: WebSocket;
  mic?: MediaStream;
  source?: MediaStreamAudioSourceNode;
  capture?: AudioWorkletNode;
  limit?: number;
  nextTime: number;
  last?: AudioBufferSourceNode;
};

function releaseMic(session: Session) {
  window.clearTimeout(session.limit);
  session.mic?.getTracks().forEach((track) => track.stop());
  session.source?.disconnect();
  session.capture?.port.close();
  session.capture?.disconnect();
  session.capture = undefined;
  session.mic = undefined;
  session.source = undefined;
}

function play(session: Session, data: ArrayBuffer) {
  const pcm = new Int16Array(data);
  const { context } = session;
  const buffer = context.createBuffer(1, pcm.length, 24000);
  const channel = buffer.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i] / 32768;
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  session.nextTime = Math.max(context.currentTime, session.nextTime);
  source.start(session.nextTime);
  session.nextTime += buffer.duration;
  session.last = source;
}

export default function RealtimeSession({
  model,
  rate,
  voice,
  cloned,
  children,
}: {
  model: string;
  rate: number;
  voice: string;
  cloned: boolean;
  children: (connected: boolean) => ReactNode;
}) {
  const current = useRef<Session | null>(null);
  const [stage, setStage] = useState<Stage>('idle');
  const [error, setError] = useState('');
  const [answers, setAnswers] = useState<string[]>([]);

  function dispose() {
    const session = current.current;
    if (!session) return;
    current.current = null;
    releaseMic(session);
    session.socket?.close();
    void session.context.close();
  }
  useEffect(() => {
    window.addEventListener('pagehide', dispose);
    return () => {
      window.removeEventListener('pagehide', dispose);
      dispose();
    };
  }, []);

  function stop(message = '') {
    dispose();
    setStage('idle');
    setError(message);
  }

  async function connect() {
    if (current.current) return;
    setError('');
    setStage('connecting');
    let session: Session;
    try {
      session = { context: new AudioContext({ sampleRate: rate }), nextTime: 0 };
    } catch {
      stop('浏览器无法创建音频设备，请检查播放权限。');
      return;
    }
    current.current = session;
    try {
      await session.context.resume();
      await session.context.audioWorklet.addModule('/pcm-capture.js');
      if (current.current !== session) return;
      const url = new URL('/api/audio/realtime', location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('model', model);
      if (voice) url.searchParams.set(cloned ? 'clone' : 'voice', voice);
      const socket = new WebSocket(url);
      session.socket = socket;
      socket.binaryType = 'arraybuffer';
      socket.onclose = () => {
        if (current.current === session) stop('实时连接已断开。');
      };
      socket.onerror = () => {
        if (current.current === session) stop('实时服务连接失败，请检查网关配置。');
      };
      socket.onmessage = (event) => {
        if (current.current !== session) return;
        try {
          if (event.data instanceof ArrayBuffer) {
            play(session, event.data);
            setStage('playing');
            return;
          }
          const message = JSON.parse(event.data);
          if (message.type === 'error') stop(message.text);
          if (message.type === 'ready') {
            setAnswers([]);
            setStage('ready');
          }
          if (message.type === 'synthesizing') setStage('synthesizing');
          if (message.type === 'text')
            setAnswers((prev) => [...prev.slice(0, -1), (prev.at(-1) || '') + message.text]);
          if (message.type === 'done') {
            const ready = () => {
              if (current.current === session) setStage('ready');
            };
            if (session.last && session.context.currentTime < session.nextTime) session.last.onended = ready;
            else ready();
          }
        } catch {
          stop('实时回复格式无效，已关闭会话。');
        }
      };
    } catch {
      if (current.current === session) stop('无法启动实时语音，请使用支持 AudioWorklet 的浏览器。');
    }
  }

  function finish(session: Session) {
    if (current.current !== session || !session.mic || !session.capture) return;
    window.clearTimeout(session.limit);
    session.mic.getTracks().forEach((track) => track.stop());
    session.mic = undefined;
    setStage('waiting');
    session.capture.port.postMessage('flush');
  }

  async function record() {
    const session = current.current;
    const socket = session?.socket;
    if (!session || !socket || socket.readyState !== WebSocket.OPEN) return;
    setStage('opening');
    try {
      await session.context.resume();
      if (current.current !== session) return;
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true },
      });
      if (current.current !== session) {
        mic.getTracks().forEach((track) => track.stop());
        return;
      }
      session.mic = mic;
      const capture = new AudioWorkletNode(session.context, 'pcm-capture', { numberOfOutputs: 0 });
      session.capture = capture;
      session.source = session.context.createMediaStreamSource(mic);
      session.last = undefined;
      let bytes = 0;
      capture.port.onmessage = (event) => {
        if (
          current.current !== session ||
          session.capture !== capture ||
          socket.readyState !== WebSocket.OPEN
        )
          return;
        if (event.data === 'end') {
          releaseMic(session);
          if (!bytes) {
            stop('未录到声音，请检查麦克风。');
            return;
          }
          setAnswers((prev) => [...prev, '']);
          socket.send('commit');
        } else {
          if (socket.bufferedAmount > 1024 * 1024) {
            stop('网络拥堵，已停止录音。');
            return;
          }
          bytes += event.data.byteLength;
          socket.send(event.data);
        }
      };
      session.source.connect(capture);
      session.limit = window.setTimeout(() => finish(session), 60000);
      setStage('recording');
    } catch {
      if (current.current === session) stop('无法使用麦克风，请检查设备和网站权限。');
    }
  }

  function action() {
    if (stage === 'idle') void connect();
    else if (stage === 'ready') void record();
    else if (stage === 'recording' && current.current) finish(current.current);
  }
  return (
    <>
      <section className="voice-panel">
        <h2>实时对话</h2>
        {children(stage !== 'idle')}
        <p>连接后点击“开始说话”才会打开麦克风并实时发送声音。每轮最多 60 秒，结束后自动播放回答。</p>
        {error && (
          <div className="voice-error" role="alert">
            {error}
          </div>
        )}
        <button
          className={'voice-primary' + (stage === 'recording' ? ' is-live' : '')}
          disabled={!['idle', 'ready', 'recording'].includes(stage)}
          onClick={action}
        >
          {labels[stage]}
        </button>
        {stage !== 'idle' && (
          <button className="voice-disconnect" onClick={() => stop()}>
            断开会话
          </button>
        )}
        <small>按网关用量计费。空闲 2 分钟自动断开，切换模型或功能会结束当前会话。</small>
      </section>
      <section className="voice-panel voice-output">
        <h2>语音回答</h2>
        {!answers.length && (
          <div className="voice-scene">
            <strong>{stage === 'idle' ? '连接后可开始多轮对话。' : labels[stage]}</strong>
          </div>
        )}
        <div role="log" className="voice-log">
          {answers.map((answer, i) => (
            <p key={i}>
              <small>第 {i + 1} 轮</small>
              {answer || (stage === 'waiting' ? '正在回答…' : '本轮暂无文字')}
            </p>
          ))}
        </div>
      </section>
    </>
  );
}
