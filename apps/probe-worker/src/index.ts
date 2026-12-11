import { connect } from 'cloudflare:sockets';
import { type Env, handle } from './probe';

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env, connect);
  },
};
