export function build({ Gtk, send }) {
  const area = new Gtk.DrawingArea({ hexpand: true, vexpand: true });
  let frames = 0;
  area.set_draw_func((_area, cr, width) => {
    frames += 1;
    cr.setSourceRGB(0.2, 0.52, 0.89);
    for (let i = 0; i < 30; i++)
      cr.rectangle(width / 2 - 20 + (width / 2 - 40) * Math.sin(Date.now() / 700 + i), i * 15, 40, 12);
    cr.fill();
    cr.$dispose();
  });
  area.add_tick_callback(() => {
    area.queue_draw();
    return true;
  });
  setInterval(() => {
    send({ method: 'page/frames', params: { frames } });
    frames = 0;
  }, 1000);
  return area;
}
