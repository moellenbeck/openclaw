import http from 'node:http';
// Fixed-target transport only. Agent and model stay on the internal network.
http.createServer((request, response) => {
  const upstream = http.request({hostname:'gateway',port:18789,path:request.url,method:request.method,
    headers:{...request.headers,host:request.headers.host ?? 'ingress:8080'}}, remote => {
    response.writeHead(remote.statusCode ?? 502,remote.headers);
    remote.pipe(response);
  });
  upstream.on('error', () => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
  request.on('aborted',()=>upstream.destroy());
  response.on('close',()=>upstream.destroy());
  request.pipe(upstream);
}).listen(8080,'0.0.0.0');
