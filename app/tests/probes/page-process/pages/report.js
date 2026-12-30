export function build({ Adw, Gtk, send, onMessage }) {
  const page = new Adw.PreferencesPage();
  const group = new Adw.PreferencesGroup({ title: 'Weekly report', description: 'An example page' });
  for (const [title, count] of [
    ['Apples', '12'],
    ['Pears', '7'],
  ]) {
    const row = new Adw.ActionRow({ title });
    row.add_suffix(new Gtk.Label({ label: count }));
    group.add(row);
  }
  const field = new Adw.EntryRow({ title: 'Type here' });
  field.connect('changed', () => send({ method: 'page/typed', params: { text: field.text } }));
  const button = new Adw.ButtonRow({ title: 'Send' });
  button.connect('activated', () => send({ method: 'page/clicked', params: { text: field.text } }));
  group.add(field);
  group.add(button);
  page.add(group);
  onMessage((message) => send({ method: 'page/heard', params: { method: message.method } }));
  return page;
}
