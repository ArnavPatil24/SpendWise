import { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, Play, RefreshCw, ShieldCheck, Smartphone, Trash2 } from 'lucide-react';
import api, { API_URL, errorMessage } from '../../api/client';
import Switch from '../ui/Switch';
import { useFinance } from '../../context/FinanceContext';
import { useToast } from '../../context/ToastContext';
import { useConfirm } from '../../context/ConfirmContext';
import { useFormat } from '../../hooks/useFormat';

const SAMPLE_SMS = 'Rs. 340.00 debited from A/c XX1234 to Swiggy on 18-12-26 via UPI';

/** Settings panel for automatic transaction capture from phone SMS automation webhooks. */
export default function SmsAutomationPanel() {
  const { refresh } = useFinance();
  const { fmt, fmtDate } = useFormat();
  const toast = useToast();
  const confirm = useConfirm();

  const [status, setStatus] = useState({ configured: false, enabled: false, lastUsedAt: null });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [newToken, setNewToken] = useState('');
  const [copied, setCopied] = useState('');
  const [sampleText, setSampleText] = useState(SAMPLE_SMS);
  const [testing, setTesting] = useState(false);

  const endpoint = `${API_URL}/webhooks/sms`;

  useEffect(() => {
    let cancelled = false;
    api.get('/webhooks/status')
      .then(({ data }) => { if (!cancelled) setStatus(data); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  async function copy(label, value) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied(c => (c === label ? '' : c)), 1800);
    } catch {
      toast.error('Could not copy to clipboard.');
    }
  }

  async function generate() {
    if (status.configured) {
      const ok = await confirm({
        title: 'Rotate webhook token?',
        message: 'Your old token will stop working immediately. You will need to paste the new token into your phone shortcut.',
        confirmLabel: 'Rotate token'
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const { data } = await api.post('/webhooks/token');
      setNewToken(data.token);
      setStatus({ configured: true, enabled: true, lastUsedAt: status.lastUsedAt });
      toast.success(status.configured ? 'New webhook token generated.' : 'Webhook token generated.');
    } catch (err) {
      toast.error(errorMessage(err, 'Could not generate webhook token.'));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(enabled) {
    setBusy(true);
    try {
      const { data } = await api.patch('/webhooks/toggle', { enabled });
      setStatus(s => ({ ...s, enabled: data.enabled }));
      toast.success(data.enabled ? 'SMS webhook enabled.' : 'SMS webhook paused.');
    } catch (err) {
      toast.error(errorMessage(err, 'Could not update webhook status.'));
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    const ok = await confirm({
      title: 'Revoke SMS webhook?',
      message: 'Incoming phone SMS requests will be rejected until you generate a new token.',
      confirmLabel: 'Revoke token'
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.delete('/webhooks/token');
      setNewToken('');
      setStatus({ configured: false, enabled: false, lastUsedAt: null });
      toast.success('Webhook token revoked.');
    } catch (err) {
      toast.error(errorMessage(err, 'Could not revoke token.'));
    } finally {
      setBusy(false);
    }
  }

  async function runTest() {
    if (!sampleText.trim()) return;
    setTesting(true);
    try {
      const { data } = await api.post('/webhooks/test', { text: sampleText.trim() });
      if (data.logged) {
        toast.success(`Logged ${data.transaction.title} (${fmt(data.transaction.amount)}) in ${data.transaction.category}.`);
        await refresh('transactions');
      } else {
        toast.info(data.reason || 'Message was ignored.');
      }
    } catch (err) {
      toast.error(errorMessage(err, 'Could not test SMS parser.'));
    } finally {
      setTesting(false);
    }
  }

  const pillClass = !status.configured ? 'neutral' : status.enabled ? 'ok' : 'warn';
  const pillLabel = !status.configured ? 'Not set up' : status.enabled ? 'Active' : 'Paused';

  return (
    <section className="panel panel-wide">
      <div className="settings-head">
        <i className="tile tile-brand"><Smartphone size={19} /></i>
        <div>
          <h3>Auto-collect from phone SMS</h3>
          <p>Forward bank &amp; UPI alerts from iOS Shortcuts or Android MacroDroid. Raw SMS text is parsed in memory and never stored.</p>
        </div>
        <span className={`status-pill ${pillClass} head-action`}>{pillLabel}</span>
      </div>

      {!loading && (
        <div className="form">
          {!status.configured ? (
            <div className="btn-group">
              <button type="button" className="btn btn-primary" disabled={busy} onClick={generate}>
                <KeyRound size={16} /> {busy ? 'Generating…' : 'Generate webhook token'}
              </button>
            </div>
          ) : (
            <>
              <div className="setting-row">
                <div>
                  <strong>Accept incoming SMS webhooks</strong>
                  <small>{status.lastUsedAt ? `Last auto-logged on ${fmtDate(status.lastUsedAt)}` : 'Token active (stored as a SHA-256 hash)'}</small>
                </div>
                <Switch checked={status.enabled} onChange={toggle} label="Accept incoming SMS webhooks" />
              </div>

              <div className="btn-group">
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={generate}>
                  <RefreshCw size={14} /> Rotate token
                </button>
                <button type="button" className="btn btn-danger-outline btn-sm" disabled={busy} onClick={revoke}>
                  <Trash2 size={14} /> Revoke
                </button>
              </div>
            </>
          )}

          {newToken && (
            <div className="webhook-secret" role="status">
              <div className="tip">
                <ShieldCheck size={15} />
                <span>Copy this token now — for security, it is shown only once and only its SHA-256 hash is saved.</span>
              </div>
              <div className="webhook-copy-row">
                <label>Webhook URL
                  <input value={endpoint} readOnly />
                </label>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => copy('url', endpoint)}>
                  {copied === 'url' ? <><Check size={14} /> Copied</> : <><Copy size={14} /> Copy URL</>}
                </button>
              </div>
              <div className="webhook-copy-row">
                <label>Header: X-Webhook-Token
                  <input value={newToken} readOnly />
                </label>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => copy('token', newToken)}>
                  {copied === 'token' ? <><Check size={14} /> Copied</> : <><Copy size={14} /> Copy token</>}
                </button>
              </div>
            </div>
          )}

          <details className="webhook-guide">
            <summary>How to connect iPhone Shortcuts or Android MacroDroid</summary>
            <ol>
              <li><strong>iPhone (Shortcuts app):</strong> Automation → <em>Message</em> (contains <code>debited</code>, <code>credited</code>, or <code>UPI</code>) → <em>Get Contents of URL</em>.</li>
              <li><strong>Android (MacroDroid / SMS Forwarder):</strong> Trigger <em>SMS Received</em> → Action <em>HTTP Request (POST)</em>.</li>
              <li>Set <strong>URL</strong> to <code>{endpoint}</code>, Method <strong>POST</strong>, Header <code>X-Webhook-Token</code> to your token, and JSON body <code>{`{"text": "<SMS text>"}`}</code>.</li>
            </ol>
          </details>

          <div className="webhook-test">
            <label>Test SMS parser live
              <input
                value={sampleText}
                onChange={e => setSampleText(e.target.value)}
                placeholder="Paste a sample bank/UPI SMS alert…"
                maxLength={1000}
              />
            </label>
            <button type="button" className="btn btn-secondary btn-sm" disabled={testing || sampleText.trim().length < 5} onClick={runTest}>
              <Play size={14} /> {testing ? 'Testing…' : 'Test & log sample SMS'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
