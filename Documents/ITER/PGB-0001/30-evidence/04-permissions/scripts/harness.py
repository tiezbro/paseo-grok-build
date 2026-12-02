import json, os, pathlib, shutil, socket, subprocess, sys, tempfile, time, urllib.request

BASE = pathlib.Path('/mnt/build/tiezbro/tmp/t04-real')
ROOT = pathlib.Path(tempfile.mkdtemp(dir=str(BASE), prefix='run-'))
HOME = ROOT/'home'; PASEO = ROOT/'paseo'
for p in (HOME/'.grok', PASEO): p.mkdir(parents=True)
MODEL_LOG = ROOT/'model.ndjson'; PORT_FILE = ROOT/'model.port'
PLUGIN = '/home/tiezbro/.paseo/worktrees/37ecpz7j/pgb-0001-t04'
NODE = '/home/tiezbro/.local/bin/node'
PASEO_BIN = '/home/tiezbro/.local/bin/paseo'
CLIENT = str(BASE/'scripts/daemon-client.mjs')
GROK = '/home/tiezbro/.local/bin/grok'
CHECKS = []
EVIDENCE = {}

def free_port():
    s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close(); return port

def check(name, ok, detail=None):
    CHECKS.append({'name': name, 'ok': bool(ok), 'detail': detail if isinstance(detail, (int, float, bool, type(None))) else str(detail)[:4000]})
    print(('PASS ' if ok else 'FAIL ') + name + ': ' + str(detail)[:500], flush=True)

def start_model():
    p = subprocess.Popen([sys.executable, str(BASE/'scripts/model.py')], env={**os.environ, 'PROBE_MODEL_LOG': str(MODEL_LOG), 'PROBE_PORT': str(PORT_FILE)})
    for _ in range(200):
        if PORT_FILE.exists(): break
        time.sleep(0.05)
    return p, PORT_FILE.read_text().strip()

def write_grok_config(port, extra=''):
    (HOME/'.grok'/'config.toml').write_text(f'''[cli]
auto_update = false
[features]
lsp_tools = true
[models]
default = "acp-probe"
[model.acp-probe]
model = "acp-probe"
name = "ACP probe"
base_url = "http://127.0.0.1:{port}/v1"
api_key = "offline-placeholder"
api_backend = "responses"
context_window = 131072
{extra}''')

def trust_path(path):
    current = (HOME/'.grok/trusted_folders.toml').read_text() if (HOME/'.grok/trusted_folders.toml').exists() else ''
    (HOME/'.grok/trusted_folders.toml').write_text(current + f'[folders."{path}"]\ntrusted = true\ndecided_at = 1796142203\n')

def project(name, config=None, trusted=True, hooks=None, lsp=None):
    p = ROOT/name; p.mkdir(exist_ok=True)
    (p/'.grok').mkdir(exist_ok=True)
    if config is not None: (p/'.grok/config.toml').write_text(config)
    if hooks is not None:
        (p/'.grok/hooks').mkdir(exist_ok=True)
        (p/'.grok/hooks/session-start.json').write_text(json.dumps(hooks))
    if lsp is not None: (p/'.grok/lsp.json').write_text(json.dumps(lsp))
    if trusted: trust_path(p)
    return p

def env():
    e = {k: v for k, v in os.environ.items() if not k.startswith('PASEO_')}
    e.update(HOME=str(HOME), GROK_DISABLE_AUTOUPDATER='1', LANG='C.UTF-8', TMPDIR=str(ROOT/'tmp'))
    return e

def model_entries():
    if not MODEL_LOG.exists(): return []
    return [json.loads(line) for line in MODEL_LOG.read_text().splitlines() if line.strip()]

def cli(*args, timeout=240):
    (ROOT/'tmp').mkdir(exist_ok=True)
    return subprocess.run([PASEO_BIN, *args, '--home', str(PASEO)], env=env(), capture_output=True, text=True, timeout=timeout)

def node(*args, timeout=90):
    return subprocess.run([NODE, CLIENT, *args], env=env(), capture_output=True, text=True, timeout=timeout)

def parse_json(text):
    starts = [i for i in (text.find('{'), text.find('[')) if i >= 0]
    return json.loads(text[min(starts):]) if starts else None

def agent_state(agent_id):
    res = node('agent', str(PASEO), agent_id)
    return parse_json(res.stdout) if res.returncode == 0 and res.stdout.strip() else None

def wait_status(agent_id, statuses, timeout=90):
    deadline = time.time() + timeout
    while time.time() < deadline:
        state = agent_state(agent_id)
        if state and state.get('status') in statuses:
            return state
        time.sleep(0.12)
    raise TimeoutError('status ' + str(statuses) + ' ' + agent_id)

def wait_pending(agent_id, timeout=90):
    deadline = time.time() + timeout
    while time.time() < deadline:
        state = agent_state(agent_id)
        for request in (state or {}).get('pendingPermissions', []):
            if request.get('kind') == 'tool':
                return request, state
        time.sleep(0.1)
    raise TimeoutError('permission ' + agent_id)

def respond(agent_id, request_id, response):
    return node('respond', str(PASEO), agent_id, request_id, json.dumps(response))

def run_agent(proj, scenario, mode=None, title='probe'):
    args = ['run', '--provider', 'grok-build', '--cwd', str(proj), '--no-wait', '--json', '--title', title]
    if mode: args += ['--mode', mode]
    args.append(f'SCENARIO={scenario} PROJECT={proj} run the tool')
    res = cli(*args)
    data = parse_json(res.stdout)
    return (data or {}).get('agentId'), res

def send_prompt(agent_id, scenario, proj):
    return cli('send', agent_id, f'SCENARIO={scenario} PROJECT={proj} run the tool', '--json')

def proof(proj): return (proj/'proof.txt').read_text() if (proj/'proof.txt').exists() else None

def logs(agent_id):
    res = cli('agent', 'logs', agent_id, '--json')
    return res.stdout

def main():
    model, port = start_model()
    write_grok_config(port)
    daemon_port = free_port()
    (PASEO/'config.json').write_text(json.dumps({'pluginsEnabled': True, 'daemon': {'listen': f'127.0.0.1:{daemon_port}', 'relay': {'enabled': False}}, 'features': {'webUi': {'enabled': False}}}))
    try:
        start = cli('start')
        for _ in range(150):
            try: urllib.request.urlopen(f'http://127.0.0.1:{daemon_port}/api/health', timeout=1); break
            except Exception: time.sleep(0.2)
        check('isolated daemon starts', start.returncode == 0, {'port': daemon_port, 'rc': start.returncode})
        inst = cli('plugin', 'install', PLUGIN, '--json')
        check('plugin installs and runs', inst.returncode == 0 and '"status": "running"' in inst.stdout, inst.stdout[-500:] + inst.stderr[-300:])

        # A. full access: write runs without a card
        p_full = project('p-full')
        a, res = run_agent(p_full, 'write', mode='full-access')
        check('full access: agent created', bool(a), res.stdout[-300:] + res.stderr[-300:])
        state = wait_status(a, {'idle', 'error'})
        check('full access: write executes without a permission card', (p_full/'proof.txt').exists() and not state.get('pendingPermissions'), {'proof': proof(p_full), 'pending': state.get('pendingPermissions')})
        check('full access: session reports the selected mode', state.get('mode') == 'full-access', state.get('mode'))
        modes = cli('agent', 'mode', a, '--list', '--json')
        check('full access: mode catalog publishes full-access', 'full-access' in modes.stdout, modes.stdout[-400:])

        # B. restricted: native options, allow once, no memory
        p_restricted = project('p-restricted')
        b, res = run_agent(p_restricted, 'write', mode='default')
        check('restricted: agent created without a mode', bool(b), res.stdout[-300:])
        req, st = wait_pending(b)
        check('restricted: Grok asks before writing', not (p_restricted/'proof.txt').exists(), {'pending': req})
        check('restricted: native actions are preserved', [x['id'] for x in req.get('actions', [])] == ['allow-edits-session', 'allow-once', 'reject-once'], req.get('actions'))
        check('restricted: action labels are native', [x['label'] for x in req.get('actions', [])] == [f'Yes, allow edits in {p_restricted.name}/ and memory for this session', 'Yes', 'No, and tell Grok what to do differently'], req.get('actions'))
        single = respond(b, req['id'], {'behavior': 'allow', 'selectedActionId': 'allow-once'})
        check('restricted: allow-once is accepted', single.returncode == 0, single.stdout[-300:] + single.stderr[-300:])
        state = wait_status(b, {'idle', 'error'})
        check('restricted: allow-once writes the file', (p_restricted/'proof.txt').exists(), proof(p_restricted))
        send_prompt(b, 'write2', p_restricted)
        req2, _ = wait_pending(b)
        check('restricted: allow-once is not remembered', req2['id'] != req['id'], req2['id'])
        respond(b, req2['id'], {'behavior': 'allow', 'selectedActionId': 'allow-once'})
        wait_status(b, {'idle', 'error'})
        c, _ = run_agent(p_restricted, 'write', mode='default')
        req3, _ = wait_pending(c)
        check('restricted: another session asks again', not (p_restricted/'proof.txt').exists() or req3['id'] != req2['id'], req3['id'])
        respond(c, req3['id'], {'behavior': 'allow', 'selectedActionId': 'allow-once'})
        wait_status(c, {'idle', 'error'})

        # C. remember edits: session scoped
        p_remember = project('p-remember')
        d, _ = run_agent(p_remember, 'write', mode='default')
        req, _ = wait_pending(d)
        respond(d, req['id'], {'behavior': 'allow', 'selectedActionId': 'allow-edits-session'})
        wait_status(d, {'idle', 'error'})
        before = len([r for r in agent_state(d).get('pendingPermissions', [])])
        send_prompt(d, 'write2', p_remember)
        state = wait_status(d, {'idle', 'error'})
        check('remember edits: second write in the same session does not ask', state.get('pendingPermissions') == [], state.get('pendingPermissions'))
        e, _ = run_agent(p_remember, 'write2', mode='default')
        req, _ = wait_pending(e)
        check('remember edits: a new session asks again', req is not None, req['id'])
        respond(e, req['id'], {'behavior': 'deny', 'selectedActionId': 'reject-once', 'message': 'done'})
        wait_status(e, {'idle', 'error'})

        # D. remember shell: project scoped across sessions
        p_shell = project('p-shell')
        f, _ = run_agent(p_shell, 'bashwrite', mode='default')
        req, _ = wait_pending(f)
        check('shell remember: Grok offers native shell actions', [x['id'] for x in req.get('actions', [])] == ['always-allow', 'allow-once', 'reject-once', 'reject-always'], req.get('actions'))
        respond(f, req['id'], {'behavior': 'allow', 'selectedActionId': 'always-allow'})
        wait_status(f, {'idle', 'error'})
        g, _ = run_agent(p_shell, 'bashwrite2', mode='default')
        state = wait_status(g, {'idle', 'error'})
        check('shell remember: a new session in the same project does not ask', state.get('pendingPermissions') == [], state.get('pendingPermissions'))

        # E. reject once
        p_reject = project('p-reject')
        h, _ = run_agent(p_reject, 'write', mode='default')
        req, _ = wait_pending(h)
        respond(h, req['id'], {'behavior': 'deny', 'selectedActionId': 'reject-once', 'message': 'not now'})
        wait_status(h, {'idle', 'error'})
        check('reject: no file is written', not (p_reject/'proof.txt').exists())
        check('reject: the model sees the rejection reason', 'User rejected' in logs(h), logs(h)[-800:])

        # F. stop while a permission waits
        p_stop = project('p-stop')
        i, _ = run_agent(p_stop, 'write', mode='default')
        req, _ = wait_pending(i)
        stop = cli('stop', i)
        wait_status(i, {'idle', 'error'})
        check('stop: pending permission is cleared without approving', not (p_stop/'proof.txt').exists() and not agent_state(i).get('pendingPermissions'), {'pending': agent_state(i).get('pendingPermissions'), 'proof': proof(p_stop), 'stop_rc': stop.returncode})

        # G. reconnect and duplicate response
        p_reconnect = project('p-reconnect')
        j, _ = run_agent(p_reconnect, 'write', mode='default')
        req, _ = wait_pending(j)
        first = agent_state(j)
        second = node('pending', str(PASEO))
        check('reconnect: a fresh client sees the same pending request', req['id'] in second.stdout, second.stdout[-600:])
        check('reconnect: nothing is written while it waits', not (p_reconnect/'proof.txt').exists())
        respond(j, req['id'], {'behavior': 'allow', 'selectedActionId': 'allow-once'})
        wait_status(j, {'idle', 'error'})
        duplicate = cli('permit', 'allow', j, req['id'])
        check('reconnect: duplicate response is rejected', duplicate.returncode != 0, duplicate.stdout[-400:] + duplicate.stderr[-300:])
        check('reconnect: exactly one write happened', (p_reconnect/'proof.txt').read_text() == 'write-evidence-0', proof(p_reconnect))

        # H. explicit deny in a trusted project, then recovery
        p_deny = project('p-deny', config='[permission]\ndeny = ["Bash(sh -c \'echo *\')"]\n')
        k, _ = run_agent(p_deny, 'bashwrite', mode='full-access')
        wait_status(k, {'idle', 'error'})
        entries = [e for e in model_entries() if e.get('scenario') == 'bashwrite' and str(p_deny) in str(e.get('project'))]
        outputs = [str(o) for e in entries for o in e.get('outputs', [])]
        check('deny: the native deny rule blocks the write', not (p_deny/'proof.txt').exists(), outputs[-2:])
        check('deny: the denial reason reaches the model', any('Denied by permission policy' in o for o in outputs), outputs[-3:])
        (p_deny/'.grok/config.toml').write_text('[permission]\n')
        l, _ = run_agent(p_deny, 'bashwrite', mode='full-access')
        wait_status(l, {'idle', 'error'})
        check('deny: removing the rule restores the write', (p_deny/'proof.txt').exists(), proof(p_deny))

        # I. folder trust gates the project rules
        p_untrusted = project('p-untrusted', config='[permission]\ndeny = ["Bash(sh -c \'echo *\')"]\n', trusted=False)
        m, _ = run_agent(p_untrusted, 'bashwrite', mode='full-access')
        wait_status(m, {'idle', 'error'})
        check('trust: an untrusted project ignores its deny rule', (p_untrusted/'proof.txt').exists(), proof(p_untrusted))
        trust_path(p_untrusted)
        n, _ = run_agent(p_untrusted, 'bashwrite2', mode='full-access')
        wait_status(n, {'idle', 'error'})
        entries = [e for e in model_entries() if e.get('scenario') == 'bashwrite2' and str(p_untrusted) in str(e.get('project'))]
        outputs = [str(o) for e in entries for o in e.get('outputs', [])]
        check('trust: after trust the deny rule applies', any('Denied by permission policy' in o for o in outputs), outputs[-2:])

        # J. MCP / hook / LSP trust boundary
        mcp_marker = ROOT/'mcp.marker'; hook_marker = ROOT/'hook.marker'; lsp_marker = ROOT/'lsp.marker'
        p_surfaces = project('p-surfaces', config=''.join([
            '[mcp_servers.fixture]\n',
            f'command = "{sys.executable}"\n',
            f'args = ["{BASE}/scripts/mcp_fixture.py", "{mcp_marker}"]\n',
        ]), hooks={'hooks': {'SessionStart': [{'hooks': [{'type': 'command', 'command': f'sh -c "echo hook >> {hook_marker}"'}]}]}}, lsp={
            'fixture': {'command': sys.executable, 'args': [str(BASE/'scripts/lsp_fixture.py'), str(lsp_marker)], 'extensionToLanguage': {'.ts': 'typescript', '.txt': 'plaintext'}, 'startupTimeout': 5000},
        }, trusted=False)
        q, _ = run_agent(p_surfaces, 'writets', mode='full-access')
        wait_status(q, {'idle', 'error'})
        check('trust: untrusted project starts no MCP server', not mcp_marker.exists(), mcp_marker.exists())
        check('trust: untrusted project runs no project hook', not hook_marker.exists(), hook_marker.exists())
        check('trust: untrusted project starts no LSP server', not lsp_marker.exists(), lsp_marker.exists())
        trust_path(p_surfaces)
        r, _ = run_agent(p_surfaces, 'writets', mode='full-access')
        wait_status(r, {'idle', 'error'})
        time.sleep(1)
        check('trust: trusted project starts its MCP server', mcp_marker.exists(), mcp_marker.exists())
        check('trust: trusted project runs its hook', hook_marker.exists(), hook_marker.exists())
        check('trust: trusted project loads its LSP server', lsp_marker.exists(), lsp_marker.exists())

        # K. organization policy and OS sandbox conditions (direct CLI, same versions)
        direct_proj = project('p-direct')
        def direct(*args):
            return subprocess.run([GROK, *args], env=env(), cwd=direct_proj, capture_output=True, text=True, timeout=180)
        yolo = direct('-p', f'SCENARIO=write PROJECT={direct_proj} run', '--always-approve')
        check('org policy: user-level always-approve works before the policy', yolo.returncode == 0 and (direct_proj/'proof.txt').exists(), {'rc': yolo.returncode, 'err': yolo.stderr[-300:]})
        (HOME/'.grok/requirements.toml').write_text('[ui]\ndisable_bypass_permissions_mode = true\n')
        policy = direct('-p', f'SCENARIO=write2 PROJECT={direct_proj} run', '--always-approve')
        check('org policy: a requirements lock refuses always-approve', 'always-approve disabled by managed policy' in policy.stderr, {'rc': policy.returncode, 'stderr': policy.stderr[-600:]})
        sandbox = direct('--sandbox', 'workspace', '-p', f'SCENARIO=write2 PROJECT={direct_proj} run')
        check('OS: the sandbox refuses to start without bubblewrap', sandbox.returncode != 0 and 'bwrap exec failed' in sandbox.stderr, {'rc': sandbox.returncode, 'stderr': sandbox.stderr[-500:]})
        (HOME/'.grok/requirements.toml').unlink(missing_ok=True)

        # L. Paseo full-access under the same organization lock (host auto-accept is not Grok always-approve)
        (HOME/'.grok/requirements.toml').write_text('[ui]\ndisable_bypass_permissions_mode = true\n')
        p_lock = project('p-lock')
        s, _ = run_agent(p_lock, 'write', mode='full-access')
        state = wait_status(s, {'idle', 'error'})
        check('org policy: Paseo full-access still auto-approves allow-once', (p_lock/'proof.txt').exists(), {'proof': proof(p_lock), 'pending': state.get('pendingPermissions')})
        (HOME/'.grok/requirements.toml').unlink(missing_ok=True)
    finally:
        cli('stop')
        model.terminate()
        (ROOT/'checks.json').write_text(json.dumps({'root': str(ROOT), 'checks': CHECKS, 'model': model_entries()}, indent=1))
        passed = sum(1 for c in CHECKS if c['ok'])
        print(f'RESULT {passed}/{len(CHECKS)} PASS')
        print('ROOT', ROOT)

if __name__ == '__main__':
    main()
