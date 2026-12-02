import json, pathlib, sys

marker = pathlib.Path(sys.argv[1])
marker.write_text('started\n')

stream = sys.stdin.buffer
out = sys.stdout.buffer

def send(payload):
    body = json.dumps(payload).encode()
    out.write(f'Content-Length: {len(body)}\r\n\r\n'.encode() + body)
    out.flush()

while True:
    headers = {}
    while True:
        line = stream.readline()
        if not line:
            sys.exit(0)
        line = line.strip()
        if not line:
            break
        key, _, value = line.decode().partition(':')
        headers[key.lower()] = value.strip()
    length = int(headers.get('content-length', '0'))
    if length <= 0:
        continue
    message = json.loads(stream.read(length))
    method = message.get('method')
    if method == 'initialize':
        send({'jsonrpc': '2.0', 'id': message['id'], 'result': {
            'capabilities': {'textDocumentSync': 1, 'diagnosticProvider': {'interFileDependencies': False, 'workspaceDiagnostics': False}},
            'serverInfo': {'name': 'fixture-lsp', 'version': '1.0.0'},
        }})
    elif method == 'shutdown':
        send({'jsonrpc': '2.0', 'id': message['id'], 'result': None})
    elif message.get('id') is not None:
        send({'jsonrpc': '2.0', 'id': message['id'], 'result': None})
