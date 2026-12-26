// What a page of the settings is made of, for the modules that add pages of their own too.

export function Setting(props: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b py-4 last:border-b-0">
      <div className="min-w-60 flex-1">
        <h4 className="text-sm font-semibold">{props.title}</h4>
        <p className="text-[13px] text-muted-foreground">{props.hint}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">{props.children}</div>
    </section>
  );
}

/** `actions` stand across from the title. */
export function Group(props: { title: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{props.title}</h3>
        {props.actions && <div className="flex flex-wrap items-center gap-2">{props.actions}</div>}
      </div>
      {props.children}
    </section>
  );
}
