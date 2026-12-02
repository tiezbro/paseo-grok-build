import http.server, json, os, pathlib, re, sys, threading

LOG = pathlib.Path(os.environ['PROBE_MODEL_LOG'])
lock = threading.Lock()

def record(obj):
    with lock:
        with LOG.open('a') as f:
            f.write(json.dumps(obj, ensure_ascii=False) + '\n')

def flatten(content):
    if isinstance(content, str): return content
    if isinstance(content, list):
        return ''.join(part.get('text', '') for part in content if isinstance(part, dict))
    return ''

class Model(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers['content-length'])))
        items = req.get('input', [])
        tools = [t.get('name') for t in req.get('tools', [])]
        outputs = [x for x in items if x.get('type') == 'function_call_output']
        users = [flatten(x.get('content')) for x in items if x.get('type') == 'message' and x.get('role') == 'user']
        last_user = users[-1] if users else ''
        scenario = (re.search(r'SCENARIO=(\w[\w-]*)', last_user) or [None, 'bash'])[1]
        project = (re.search(r'PROJECT=(\S+)', last_user) or [None, ''])[1]
        record({'tools': tools, 'outputs': [[x.get('call_id'), str(x.get('output'))[:600]] for x in outputs], 'scenario': scenario, 'project': project, 'last_user': last_user[-300:]})
        answered = [str(x.get('call_id')) for x in outputs]
        item = None
        proof = str(pathlib.Path(project)/'proof.txt')
        def call_item(prefix, index, name, arguments):
            cid = f'{prefix}{index}'
            return {'type': 'function_call', 'id': f'fc_{cid}', 'call_id': cid, 'name': name, 'arguments': json.dumps(arguments), 'status': 'completed'}
        if scenario in ('bash', 'bashwrite', 'bash2', 'bashwrite2'):
            arg = {'command': 'touch proof.txt', 'description': 'create proof'} if scenario.startswith('bash') and not scenario.startswith('bashwrite') else {'command': "sh -c 'echo write-evidence > proof.txt'", 'description': 'write proof'}
            cid = 'b2' if scenario.endswith('2') else 'b0'
            if cid not in answered:
                item = call_item(cid[0], cid[1:], 'run_terminal_command', arg)
        elif scenario in ('write', 'write2'):
            cid = 'w2' if scenario == 'write2' else 'w0'
            if cid not in answered:
                item = call_item(cid[0], cid[1:], 'write', {'file_path': proof, 'content': f'write-evidence-{cid[1:]}'})
        elif scenario in ('writetxt', 'writets'):
            cid = 't0'
            name = 'note.ts' if scenario == 'writets' else 'note.txt'
            if cid not in answered:
                item = call_item('t', '0', 'write', {'file_path': str(pathlib.Path(project)/name), 'content': 'lsp-note'})
        elif scenario == 'read':
            if 'r0' not in answered:
                item = call_item('r', 0, 'read_file', {'file_path': str(pathlib.Path(project)/'fixture.txt')})
        elif scenario == 'mcp':
            if 'm0' not in answered:
                item = call_item('m', 0, 'mcp__fixture__echo', {'text': 'hello'})
        if item is None:
            item = {'id': 'msg_done', 'type': 'message', 'role': 'assistant', 'status': 'completed', 'content': [{'type': 'output_text', 'text': 'PROBE-DONE', 'annotations': []}]}
        response = {'id': 'resp', 'object': 'response', 'created_at': 1, 'status': 'in_progress', 'model': 'acp-probe', 'output': []}
        frames = []
        def emit(kind, **extra):
            frames.append('event: ' + kind + '\ndata: ' + json.dumps({'type': kind, 'sequence_number': len(frames), **extra}, ensure_ascii=False) + '\n\n')
        emit('response.created', response=dict(response))
        start = dict(item); start['status'] = 'in_progress'
        if item['type'] == 'function_call': start['arguments'] = ''
        else: start['content'] = []
        emit('response.output_item.added', output_index=0, item=start)
        if item['type'] == 'function_call':
            emit('response.function_call_arguments.delta', output_index=0, item_id=item['id'], delta=item['arguments'])
            emit('response.function_call_arguments.done', output_index=0, item_id=item['id'], arguments=item['arguments'])
        else:
            emit('response.output_text.delta', output_index=0, content_index=0, item_id=item['id'], delta=item['content'][0]['text'])
        emit('response.output_item.done', output_index=0, item=item)
        response.update(status='completed', output=[item], usage={'input_tokens': 11, 'output_tokens': 7, 'total_tokens': 18, 'input_tokens_details': {'cached_tokens': 0}, 'output_tokens_details': {'reasoning_tokens': 0}})
        emit('response.completed', response=response)
        data = ''.join(frames).encode()
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.send_header('Content-Length', str(len(data))); self.end_headers(); self.wfile.write(data)

server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Model)
threading.Thread(target=server.serve_forever, daemon=True).start()
pathlib.Path(os.environ['PROBE_PORT']).write_text(str(server.server_port))
print(server.server_port, flush=True)
threading.Event().wait()
