//! Chạy js/notify.js (cùng các tệp giáo án, mức sẵn sàng, vùng nhịp tim của giao diện) trong QuickJS.
//! Mỗi lần gọi dùng một môi trường mới: gọn, không giữ trạng thái, và chỉ vài mili giây.
use rquickjs::function::Rest;
use rquickjs::loader::{ImportAttributes, Loader, Resolver};
use rquickjs::{CatchResultExt, Context, Ctx, Function, Module, Object, Runtime};
use runlab_core::PUBLIC;
use serde_json::Value;

const NOTIFY: &str = include_str!("../js/notify.js");

struct Names;
impl Resolver for Names {
    // Mọi module nằm cùng một chỗ: "./plan.js" và "plan.js" là một.
    fn resolve<'js>(&mut self, _: &Ctx<'js>, _: &str, name: &str, _: Option<ImportAttributes<'js>>) -> rquickjs::Result<String> {
        Ok(name.trim_start_matches("./").to_string())
    }
}

struct Sources;
impl Loader for Sources {
    fn load<'js>(&mut self, ctx: &Ctx<'js>, name: &str, _: Option<ImportAttributes<'js>>) -> rquickjs::Result<Module<'js, rquickjs::module::Declared>> {
        let src = if name == "notify.js" {
            Some(NOTIFY)
        } else {
            PUBLIC.get_file(format!("js/{name}")).and_then(|f| f.contents_utf8())
        };
        let src = src.ok_or_else(|| rquickjs::Error::new_loading(name))?;
        Module::declare(ctx.clone(), name, src)
    }
}

/// Gọi một hàm được export trong notify.js với các đối số JSON; kết quả cũng là JSON.
pub fn call(func: &str, args: &[Value]) -> Result<Value, String> {
    let rt = Runtime::new().map_err(|e| e.to_string())?;
    rt.set_memory_limit(64 << 20);
    rt.set_loader(Names, Sources);
    let ctx = Context::full(&rt).map_err(|e| e.to_string())?;
    ctx.with(|ctx| {
        let ns: Object = Module::import(&ctx, "notify.js").catch(&ctx).map_err(|e| e.to_string())?
            .finish().catch(&ctx).map_err(|e| e.to_string())?;
        let f: Function = ns.get(func).catch(&ctx).map_err(|e| format!("{func}: {e}"))?;
        let mut js = Vec::with_capacity(args.len());
        for a in args { js.push(ctx.json_parse(a.to_string()).catch(&ctx).map_err(|e| e.to_string())?); }
        let out: rquickjs::Value = f.call((Rest(js),)).catch(&ctx).map_err(|e| format!("{func}: {e}"))?;
        let text = ctx.json_stringify(out).catch(&ctx).map_err(|e| e.to_string())?;
        match text {
            Some(s) => serde_json::from_str(&s.to_string().map_err(|e| e.to_string())?).map_err(|e| e.to_string()),
            None => Ok(Value::Null),
        }
    })
}

/// Chạy QuickJS trên luồng blocking riêng để không làm chậm các yêu cầu mạng khác trên Tokio.
pub async fn call_async(func: &'static str, args: Vec<Value>) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || call(func, &args)).await.map_err(|e| e.to_string())?
}
