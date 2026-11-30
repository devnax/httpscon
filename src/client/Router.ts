export type RouterConfig = {
  basePath?: string;
};

class Router {
  config: RouterConfig;
  constructor(config: RouterConfig) {
    this.config = config;
  }
  get() {}
  post() {}
  put() {}
  delete() {}
  patch() {}
  options() {}
}

export default Router;
