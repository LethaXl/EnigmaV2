import { memo, useEffect, useRef, useState, type RefObject } from 'react';
import { Check, ChevronDown, CircleAlert, CircleHelp, Clipboard, ClipboardPaste, Copy, Eye, EyeOff, KeyRound, Lock, LockKeyhole, LockKeyholeOpen, Maximize2, Minimize2, ShieldCheck, Unlock, X } from 'lucide-react';
import { decryptMessages, encryptText, encryptionKeyLimit, errorMessage, keyTooLong } from './crypto';
import './App.css';

const inputHint = 'Enter a message or ciphertext to continue.';
const keyHint = 'Enter a secret key.';

function describeFailure(message: string, action: 'encrypt' | 'decrypt') {
  switch (message) {
    case keyTooLong:
      return { heading: 'Secret key too long', detail: `Use up to ${encryptionKeyLimit} Unicode code points for encryption.`, keyError: true };
    case 'The secret key contains invalid Unicode.':
      return { heading: 'Invalid secret key', detail: 'Use valid Unicode characters.', keyError: true };
    case 'Incorrect secret key or modified ciphertext.':
      return { heading: 'Decryption failed', detail: 'The secret key is incorrect or the encrypted message has been modified.' };
    case 'Invalid ciphertext format.':
      return { heading: 'Invalid ciphertext', detail: 'Check that you pasted the complete encrypted message, including all separators.' };
    case 'Unsupported encryption version.':
      return { heading: 'Unsupported encryption version', detail: 'Use a version of Enigma that supports this message format.' };
    default:
      return { heading: action === 'encrypt' ? 'Encryption failed' : 'Decryption failed', detail: message };
  }
}

function EditorSize({ target, editor }: { target: RefObject<HTMLTextAreaElement | null>; editor: 'input' | 'output' }) {
  const [expanded, setExpanded] = useState(false);
  const baseline = useRef<HTMLSpanElement>(null);
  const reset = useRef<Animation | null>(null);
  const [resized, setResized] = useState(false);

  useEffect(() => {
    const field = target.current!;
    const reference = baseline.current!;
    // Observe the CSS default too, since a manually resized field may stay fixed across breakpoints.
    const observer = new ResizeObserver(() => {
      if (!reset.current) setResized(field.offsetHeight !== reference.offsetHeight);
    });
    function resumeDrag(event: PointerEvent) {
      if (!reset.current) return;
      const rect = field.getBoundingClientRect();
      if (rect.bottom - event.clientY > 24 || rect.right - event.clientX > 24) return;
      // Hand the current height back to the native resize grip before dragging.
      field.style.height = rect.height + 'px';
      reset.current.cancel();
      reset.current = null;
      setResized(field.offsetHeight !== reference.offsetHeight);
    }
    field.addEventListener('pointerdown', resumeDrag);
    observer.observe(field, { box: 'border-box' });
    observer.observe(reference);
    return () => {
      observer.disconnect();
      field.removeEventListener('pointerdown', resumeDrag);
      reset.current?.cancel();
      reset.current = null;
    };
  }, [target]);

  function resetHeight() {
    const field = target.current;
    if (!field || reset.current || !resized) return;
    const height = field.getBoundingClientRect().height;
    field.style.removeProperty('height');
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setResized(false);
      return;
    }
    // The implicit end keyframe follows the responsive CSS height.
    const animation = field.animate([{ height: height + 'px', offset: 0 }], {
      duration: 200, easing: 'ease-out',
    });
    reset.current = animation;
    animation.onfinish = () => {
      if (reset.current !== animation) return;
      reset.current = null;
      setResized(false);
    };
  }

  return (
    <>
      <span ref={baseline} className="height-reference" aria-hidden="true" />
      <button type="button" className="expand-size" aria-controls={editor}
        aria-label={`${expanded ? 'Restore' : 'Expand'} ${editor} editor`}
        aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
      </button>
      <button type="button" className="reset-size" disabled={!resized}
        aria-label="Reset size" onClick={resetHeight}>
        <Minimize2 aria-hidden="true" />
      </button>
    </>
  );
}

const OutputBody = memo(function OutputBody({ target, output, failure }: {
  target: RefObject<HTMLTextAreaElement | null>;
  output: string;
  failure: ReturnType<typeof describeFailure> | null;
}) {
  return (
    <div className="relative">
      <textarea ref={target} id="output" value={output} readOnly spellCheck={false}
        aria-describedby={failure ? 'output-error' : undefined}
        placeholder={failure ? '' : 'Your result will appear here…'} />
      {failure && (
        <div id="output-error" role="alert">
          <CircleAlert aria-hidden="true" />
          <strong>{failure.heading}</strong>
          <p>{failure.detail}</p>
        </div>
      )}
    </div>
  );
});

function App() {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const outputRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [key, setKey] = useState('');
  const [visible, setVisible] = useState(false);
  const [output, setOutput] = useState('');
  const [notice, setNotice] = useState('');
  const [clipboardError, setClipboardError] = useState('');
  const [missingInput, setMissingInput] = useState(false);
  const [missingKey, setMissingKey] = useState(false);
  const [lineWarning, setLineWarning] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof describeFailure> | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  const clipboardRequest = useRef(0);

  function invalidatePending() {
    inFlight.current?.abort();
    clipboardRequest.current++;
    setNotice('');
    setClipboardError('');
  }

  function clearOutput() {
    invalidatePending();
    setOutput('');
    setFailure(null);
  }

  function editField(field: 'input' | 'key', value: string) {
    invalidatePending();
    setFailure(null);
    if (field === 'input') {
      setText(value);
      if (value) setMissingInput(false);
    } else {
      setKey(value);
      setLineWarning(false);
      if (value) setMissingKey(false);
    }
  }

  function rejectMultilineKey(value: string) {
    // Check before the browser can strip line breaks from a single-line input.
    const multiline = /[\r\n]/.test(value);
    setLineWarning(multiline);
    if (multiline) {
      setMissingKey(false);
      setClipboardError('');
    }
    return multiline;
  }

  async function paste(field: 'input' | 'key') {
    const request = ++clipboardRequest.current;
    setNotice('');
    setClipboardError('');
    try {
      const value = await navigator.clipboard.readText();
      if (request !== clipboardRequest.current) return;
      if (field === 'key' && rejectMultilineKey(value)) return;
      editField(field, value);
    } catch {
      if (request !== clipboardRequest.current) return;
      setClipboardError('Clipboard unavailable. Paste directly into the field.');
    }
  }

  async function copy() {
    if (inFlight.current || !output) return;
    const request = ++clipboardRequest.current;
    setClipboardError('');
    try {
      await navigator.clipboard.writeText(output);
      if (request !== clipboardRequest.current) return;
      setNotice('Copied');
      window.setTimeout(() => {
        if (request === clipboardRequest.current) setNotice('');
      }, 2000);
    } catch {
      if (request !== clipboardRequest.current) return;
      setNotice('');
      setClipboardError('Clipboard unavailable. Select the output and copy it manually.');
    }
  }

  async function processText(action: 'encrypt' | 'decrypt') {
    if (inFlight.current) return;
    setLineWarning(false);
    // Only the decoder knows whether a legacy message permits an empty key.
    const needsKey = action === 'encrypt' && !key;
    setMissingInput(!text);
    if (action === 'encrypt' || !text) setMissingKey(needsKey);
    if (!text || needsKey) {
      clearOutput();
      return;
    }
    // Edits can invalidate the result, but only settlement releases the lock.
    invalidatePending();
    const operation = new AbortController();
    inFlight.current = operation;
    setBusy(true);
    try {
      const result = action === 'encrypt'
        ? await encryptText(text, key)
        : await decryptMessages(text, key, operation.signal);
      if (operation.signal.aborted) return;
      setMissingKey(false);
      setFailure(null);
      setOutput(result);
    } catch (error) {
      if (operation.signal.aborted) return;
      setOutput('');
      const message = errorMessage(error);
      if (message === keyHint) {
        setFailure(null);
        setMissingKey(true);
      } else {
        setMissingKey(false);
        const next = describeFailure(message, action);
        setFailure(prev => prev?.heading === next.heading && prev.detail === next.detail ? prev : next);
      }
    } finally {
      inFlight.current = null;
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto w-[calc(100%-2.5rem)] max-w-[1360px] sm:w-[calc(100%-4rem)]">
      <header>
        <h1>Enigma <span>II</span></h1>
      </header>

      <div className="workspace grid grid-cols-1 md:grid-cols-2" aria-busy={busy}>
        <section className="editor">
          <div className="toolbar">
            <label htmlFor="input">Input</label>
            <EditorSize target={inputRef} editor="input" />
            <button type="button" onClick={() => paste('input')} aria-label="Paste input"><ClipboardPaste /></button>
            <button type="button" onClick={() => editField('input', '')} aria-label="Clear input"><X /></button>
          </div>
          <textarea ref={inputRef} id="input" value={text} onChange={e => editField('input', e.target.value)}
            aria-invalid={missingInput} aria-describedby={missingInput ? 'input-error' : undefined}
            spellCheck={false} autoCapitalize="off" placeholder={missingInput ? inputHint : 'Enter a message or ciphertext…'} />
        </section>

        <section className="controls md:col-span-2 md:row-start-1">
          <div className="toolbar">
            <label htmlFor="key">Secret key</label>
            <span id="key-warning" role="alert">{lineWarning && 'Secret key must be a single line.'}</span>
          </div>
          <div className="control-row grid gap-3.5 md:grid-cols-[minmax(0,1fr)_auto] md:gap-3">
            <div className="key-field flex items-center">
              <KeyRound />
              <div className="key-entry">
                <input id="key" type={visible ? 'text' : 'password'} value={key}
                  onChange={e => editField('key', e.target.value)}
                  aria-invalid={lineWarning || missingKey || !!failure?.keyError}
                  aria-describedby={lineWarning ? 'key-warning' : missingKey ? 'key-error' : failure?.keyError ? 'output-error' : undefined}
                  onPaste={e => {
                    if (rejectMultilineKey(e.clipboardData.getData('text/plain'))) e.preventDefault();
                  }}
                  onDrop={e => {
                    if (rejectMultilineKey(e.dataTransfer.getData('text/plain'))) e.preventDefault();
                  }}
                  autoComplete="off" autoCapitalize="off" spellCheck={false}
                  data-1p-ignore="" data-lpignore="true" data-bwignore="true" data-form-type="other"
                  placeholder={missingKey ? keyHint : 'Enter secret key'} />
                {missingKey && <span aria-hidden="true">{keyHint}</span>}
              </div>
              <div className="flex">
                <button type="button" aria-label={visible ? 'Hide secret key' : 'Show secret key'}
                  onClick={() => setVisible(!visible)}>
                  {visible ? <EyeOff /> : <Eye />}
                </button>
                <button type="button" onClick={() => paste('key')} aria-label="Paste secret key" title="Paste secret key"><Clipboard /></button>
                <button type="button" onClick={() => { editField('key', ''); setVisible(false); }} aria-label="Clear secret key" title="Clear secret key"><X /></button>
              </div>
            </div>
            <div className="actions grid grid-cols-2 gap-3 md:grid-cols-[140px_140px]">
              <button type="button" aria-disabled={busy} className="primary" onClick={() => processText('encrypt')}><LockKeyhole />Encrypt</button>
              <button type="button" aria-disabled={busy} onClick={() => processText('decrypt')}><LockKeyholeOpen />Decrypt</button>
            </div>
          </div>
        </section>

        <section className="editor">
          <div className="toolbar">
            <label htmlFor="output">Output</label>
            <EditorSize target={outputRef} editor="output" />
            <button type="button" onClick={copy} disabled={!output} aria-disabled={busy || !output} aria-label="Copy output">
              {notice ? <Check /> : <Copy />}
            </button>
            <button type="button" onClick={clearOutput} aria-label="Clear output"><X /></button>
          </div>
          <OutputBody target={outputRef} output={output} failure={failure} />
        </section>
      </div>

      <div role="status" className="sr-only">{busy ? 'Processing' : notice || (output && 'Output ready')}</div>
      <div role="alert" className="sr-only">
        <span id="input-error">{missingInput && inputHint}</span>{' '}
        <span id="key-error">{missingKey && keyHint}</span>
      </div>
      <p role="alert" className="clipboard-error">{clipboardError}</p>
      <HowItWorks />
    </main>
  );
}

function HowItWorks() {
  const [expanded, setExpanded] = useState(false);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    const section = panel.current;
    if (!expanded || !section) return;

    // Measure the final grid height. With reduced motion there are no transitions to wait for.
    let cancelled = false;
    const transitions = section.getAnimations({ subtree: true });
    Promise.allSettled(transitions.map(animation => animation.finished)).then(() => {
      if (cancelled) return;
      const header = document.querySelector('main > header');
      const top = header && ['sticky', 'fixed'].includes(getComputedStyle(header).position)
        ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
      const rect = section.getBoundingClientRect();
      const viewport = window.visualViewport;
      const bottom = viewport ? viewport.offsetTop + viewport.height : document.documentElement.clientHeight;
      const visibleTop = Math.max(top, viewport?.offsetTop ?? 0);
      if (rect.top >= visibleTop && rect.bottom <= bottom) return;

      const alignTop = rect.height > bottom - visibleTop || rect.top < visibleTop;
      window.scrollBy({
        top: alignTop ? rect.top - visibleTop : rect.bottom - bottom,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    });
    return () => { cancelled = true; };
  }, [expanded]);

  return (
    <section ref={panel} className="help">
      <h2>
        <button type="button" aria-expanded={expanded} aria-controls="instructions"
          onClick={() => setExpanded(open => !open)}>
          <CircleHelp aria-hidden="true" /> How it works
          <ChevronDown aria-hidden="true" className="chevron" />
        </button>
      </h2>
      <div id="instructions" className="help-body" aria-hidden={!expanded} inert={!expanded}>
        <div className="overflow-hidden">
          <div className="help-content">
            <div className="help-guide">
              <p className="help-line">
                <KeyRound aria-hidden="true" />
                <span>Use the same <strong>strong secret key</strong> to encrypt and decrypt. Store it securely and share it separately from the message.</span>
              </p>
              <div className="help-steps">
                <section className="help-line">
                  <Lock aria-hidden="true" />
                  <div>
                    <h3>Encrypt</h3>
                    <p>Enter a message and a strong passphrase of up to {encryptionKeyLimit} Unicode code points. Select Encrypt and copy the result.</p>
                  </div>
                </section>
                <section className="help-line">
                  <Unlock aria-hidden="true" />
                  <div>
                    <h3>Decrypt</h3>
                    <p>Paste the encrypted text and enter the original key. Select Decrypt to read the message.</p>
                  </div>
                </section>
              </div>
            </div>
            <div className="help-meta">
              <h3>Technical details</h3>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-6">
                <div><dt>Algorithm</dt><dd>AES-256-GCM</dd></div>
                <div><dt>Key derivation</dt><dd>PBKDF2-SHA-256</dd></div>
                <div><dt>Iterations</dt><dd>600,000</dd></div>
                <div><dt>Salt</dt><dd>Random 128-bit</dd></div>
                <div><dt>IV</dt><dd>Random 96-bit</dd></div>
                <div><dt>Authentication tag</dt><dd>128 bits</dd></div>
              </dl>
              <h3>Message format</h3>
              <p className="mt-1">Enigma II packs the salt, IV, encrypted text and authentication tag into a versioned binary format
                and encodes it as one Base64 string. It automatically recognizes and decrypts older formats with the original key.
                Older messages retain their original security properties.</p>
            </div>
            <div className="help-line flex-wrap items-start justify-between">
              <p className="help-line"><ShieldCheck aria-hidden="true" />Enigma II processes messages and keys locally in your browser using the Web Crypto API.</p>
              <p className="source-link ml-auto flex items-center gap-2">
                Open source <span aria-hidden="true">·</span>
                <a href="https://github.com/LethaXl/EnigmaV2" target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 text-[var(--olive)] underline-offset-4 hover:underline focus-visible:outline-offset-4">
                  <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor" className="mt-0!">
                    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82A7.65 7.65 0 0 1 8 3.87c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
                  </svg>
                  View on GitHub
                </a>
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export default App;
