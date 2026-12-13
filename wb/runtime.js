/*!
 * StudyDesk · runtime.js
 * 一个很小的 Agent Runtime：OpenAI 兼容 Provider + 工具注册 + 多步循环 + 事件轨迹。
 * 不依赖后端；可以直接在浏览器里跑。
 */
(function () {
  'use strict';

  function Provider(settings) {
    this.base = String(settings.base || '').replace(/\/+$/, '');
    this.model = settings.model;
    this.key = settings.key;
    this.thinkOff = settings.thinkOff !== false;
  }

  Provider.prototype.chat = async function (messages, tools, signal) {
    if (!this.key) throw new Error('还没有配置 API Key');
    var body = {
      model: this.model,
      messages: messages,
      temperature: 0.2,
      max_tokens: 1500
    };
    if (tools && tools.length) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    if (this.thinkOff) body.thinking = { type: 'disabled' };
    var resp = await fetch(this.base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.key },
      body: JSON.stringify(body),
      signal: signal
    });
    var text = await resp.text();
    if (!resp.ok) {
      var msg = text;
      try {
        var err = JSON.parse(text);
        msg = (err.error && err.error.message) || text;
      } catch (e) {}
      throw new Error('HTTP ' + resp.status + '：' + String(msg).slice(0, 240));
    }
    var data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error('模型返回的不是 JSON');
    }
    var message = data.choices && data.choices[0] && data.choices[0].message;
    if (!message) throw new Error('模型没有返回 message');
    if (!message.content && !message.tool_calls) {
      if (message.reasoning_content) {
        throw new Error('模型把 token 用在思考上了；请勾选「关闭思考」或换 deepseek-chat');
      }
      throw new Error('模型没有返回内容');
    }
    return { message: message, usage: data.usage || {}, raw: data };
  };

  function toToolSchema(tool) {
    return {
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters
      }
    };
  }

  function Runtime(opts) {
    this.provider = opts.provider;
    this.tools = opts.tools || [];
    this.maxSteps = opts.maxSteps || 6;
    this.systemPrompt = opts.systemPrompt || '';
    this.onEvent = opts.onEvent || function () {};
  }

  Runtime.prototype.toolMap = function () {
    var map = {};
    this.tools.forEach(function (t) { map[t.name] = t; });
    return map;
  };

  Runtime.prototype.execute = async function (call, context) {
    var map = this.toolMap();
    var tool = map[call.name];
    if (!tool) return { error: '未知工具：' + call.name };
    var args = call.args || {};
    var started = performance.now();
    var timeout = tool.timeout || 30000;
    try {
      var result = await Promise.race([
        Promise.resolve(tool.handler(args, context)),
        new Promise(function (_, reject) {
          setTimeout(function () { reject(new Error('工具执行超时（' + Math.round(timeout / 1000) + 's）')); }, timeout);
        })
      ]);
      return { result: result, ms: Math.round(performance.now() - started) };
    } catch (err) {
      return { error: String(err && err.message || err), ms: Math.round(performance.now() - started) };
    }
  };

  Runtime.prototype.run = async function (goal, context) {
    var self = this;
    var messages = [
      { role: 'system', content: this.systemPrompt },
      { role: 'user', content: goal }
    ];
    var tools = this.tools.map(toToolSchema);
    var usage = { prompt_tokens: 0, completion_tokens: 0 };
    var step = 0;

    while (step < this.maxSteps) {
      step++;
      var out;
      try {
        out = await this.provider.chat(messages, tools, context.signal);
      } catch (err) {
        this.onEvent({ type: 'error', step: step, error: String(err.message || err) });
        throw err;
      }
      usage.prompt_tokens += (out.usage.prompt_tokens || 0);
      usage.completion_tokens += (out.usage.completion_tokens || 0);

      var msg = out.message;
      var calls = (msg.tool_calls || []).map(function (c) {
        var args = {};
        try { args = JSON.parse(c.function.arguments || '{}'); } catch (e) { args = {}; }
        return { id: c.id, name: c.function.name, args: args, rawArgs: c.function.arguments };
      });

      if (!calls.length) {
        this.onEvent({ type: 'final', step: step, content: msg.content || '', usage: usage });
        messages.push({ role: 'assistant', content: msg.content || '' });
        return { final: msg.content || '', messages: messages, usage: usage };
      }

      this.onEvent({ type: 'assistant', step: step, content: msg.content || '', calls: calls });
      messages.push({
        role: 'assistant',
        content: msg.content || '',
        tool_calls: msg.tool_calls
      });

      for (var i = 0; i < calls.length; i++) {
        var call = calls[i];
        this.onEvent({ type: 'tool-start', step: step, id: call.id, name: call.name, args: call.args });
        var exec = await self.execute(call, context);
        var toolError = exec.error || (exec.result && exec.result.error);
        var payload = toolError ? { ok: false, error: toolError } : { ok: true, data: exec.result };
        this.onEvent({
          type: 'tool-end', step: step, id: call.id, name: call.name, args: call.args,
          status: toolError ? 'error' : 'done', result: exec.result, error: toolError, ms: exec.ms
        });
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(payload)
        });
      }
    }

    this.onEvent({ type: 'limit', maxSteps: this.maxSteps });
    return { final: '', messages: messages, usage: usage, limited: true };
  };

  window.WBRuntime = { Provider: Provider, Runtime: Runtime };
})();
