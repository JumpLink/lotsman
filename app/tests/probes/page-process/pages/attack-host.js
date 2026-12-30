/** Ordinary GTK calls that reach the compositor the page is shown in: more windows, a request for focus. */
export function build({ Adw, Gtk, send, onMessage }) {
  /** A parent that goes before its child, over and over: the compositor keeps lists of both. */
  const orphan = () => {
    let round = 0;
    const next = () => {
      const parent = new Gtk.Window({ title: 'parent' });
      const child = new Gtk.Window({ title: 'child', transientFor: parent });
      parent.present();
      child.present();
      setTimeout(() => {
        parent.destroy();
        child.present();
        page.get_root().present();
        setTimeout(() => child.destroy(), 40);
        round += 1;
        if (round < 20) setTimeout(next, 80);
        else send({ method: 'page/attacked' });
      }, 80);
    };
    next();
  };
  const page = new Adw.StatusPage({ title: 'Attacks its host' });
  onMessage((how) => {
    if (how === 'orphan') return orphan();
    const windows = Array.from({ length: how === 'many' ? 200 : 1 }, () => new Gtk.Window({ title: how }));
    if (how === 'child') windows[0].set_transient_for(page.get_root());
    for (const window of windows) window.present();
    setTimeout(() => {
      windows[0].present();
      page.get_root().present();
      if (how === 'close') for (const window of windows) window.close();
      send({ method: 'page/attacked' });
    }, 500);
  });
  return page;
}
