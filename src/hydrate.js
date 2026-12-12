// Attaches everything a chart config cannot carry as JSON: number formatting,
// tooltip and legend callbacks, and the small drawing plugins.
//
// This one function runs in two places: in Node for PNG/SVG rendering, and in
// the browser, where html.js inlines its source via toString(). It must
// therefore stay self-contained: no imports, no references to module scope.

export function hydrateChart(Chart, config, meta, theme, env) {
  var d = Chart.defaults;
  d.color = theme.textSecondary;
  d.borderColor = theme.grid;
  d.font.family = env.font;
  d.font.size = 12;
  d.plugins.title.color = theme.text;
  d.scale.ticks.backdropColor = theme.surface;

  var options = (config.options = config.options || {});
  var plugins = (options.plugins = options.plugins || {});
  var fmt = meta.format || {};
  var prefix = fmt.prefix || '';
  var suffix = fmt.suffix || '';
  var MINUS = String.fromCharCode(0x2212); // a true minus sign, wider than a hyphen

  function localize(n, minDec, maxDec) {
    return n.toLocaleString('en-US', { minimumFractionDigits: minDec, maximumFractionDigits: maxDec });
  }

  function formatValue(v) {
    if (typeof v !== 'number' || !isFinite(v)) return '';
    return (v < 0 ? MINUS : '') + prefix + localize(Math.abs(v), 0, 2) + suffix;
  }

  function formatPercent(share) {
    var pct = share * 100;
    if (pct > 0 && pct < 1) return '<1%';
    return Math.round(pct) + '%';
  }

  // Fewest decimals that represent `step` exactly, so every tick on an axis
  // carries the same number of places.
  function decimalsFor(step) {
    if (!(step > 0)) return 0;
    for (var places = 0; places <= 4; places++) {
      var scaled = step * Math.pow(10, places);
      if (Math.abs(scaled - Math.round(scaled)) < 1e-6) return places;
    }
    return 4;
  }

  // Axis ticks: in full below 10,000, compact (10K, 2.5M) on an axis that
  // reaches it. One style per axis.
  function formatTick(v, scale) {
    if (typeof v !== 'number' || !isFinite(v)) return v;
    if (scale.type !== 'linear' && scale.type !== 'radialLinear') return formatValue(v);
    var ticks = scale.ticks || [];
    var step = ticks.length > 1 ? Math.abs(ticks[1].value - ticks[0].value) : 0;
    var reach = Math.max(Math.abs(scale.max), Math.abs(scale.min));
    var sign = v < 0 ? MINUS : '';
    var abs = Math.abs(v);
    if (reach >= 10000) {
      if (v === 0) return prefix + '0' + suffix;
      var unit = reach >= 1e12 ? [1e12, 'T'] : reach >= 1e9 ? [1e9, 'B'] : reach >= 1e6 ? [1e6, 'M'] : [1e3, 'K'];
      var places = Math.min(decimalsFor(step / unit[0]), 2);
      return sign + prefix + localize(abs / unit[0], places, places) + unit[1] + suffix;
    }
    var dec = decimalsFor(step);
    return sign + prefix + localize(abs, dec, dec) + suffix;
  }

  // ---- axis ticks -----------------------------------------------------------
  (meta.valueAxes || []).forEach(function (id) {
    var scale = options.scales && options.scales[id];
    if (!scale) return;
    scale.ticks = scale.ticks || {};
    scale.ticks.callback = function (v) {
      return formatTick(v, this);
    };
  });

  // Ticks that start a larger unit (a new day on an hourly axis, a new month
  // on a daily one) are set in bold.
  var timeAxis = meta.timeAxis && options.scales && options.scales[meta.timeAxis.axis];
  if (timeAxis) {
    timeAxis.ticks = timeAxis.ticks || {};
    timeAxis.ticks.font = function (ctx) {
      return { weight: ctx.tick && ctx.tick.major ? 600 : 400 };
    };
    if (!meta.timeAxis.customFormat) {
      // Chart.js labels a major tick in the larger unit's format, so a day
      // axis shows "Dec 2026" on the 1st and a month axis shows "2026" in
      // January. Those read as a different kind of tick. Keep the neighbours'
      // format there ("Dec 1", "Jan 2026") and let the bold mark it. Only
      // time-of-day ticks switch, to the date ("Dec 9" among "04:00"s).
      timeAxis.ticks.callback = function (value, index, ticks) {
        var formats = this.options.time.displayFormats;
        var tick = ticks[index];
        var unit = this._unit;
        var pattern = formats[unit];
        if (tick && tick.major && this._majorUnit) {
          if (unit === 'day' || unit === 'week') pattern = formats.day;
          else if (unit !== 'month' && unit !== 'quarter') pattern = formats[this._majorUnit];
        }
        return this._adapter.format(value, pattern);
      };
    }
  }

  // ---- tooltips -------------------------------------------------------------
  var tooltip = (plugins.tooltip = plugins.tooltip || {});
  var callbacks = (tooltip.callbacks = tooltip.callbacks || {});

  function visibleTotal(chart, datasetIndex) {
    var data = chart.data.datasets[datasetIndex].data || [];
    var total = 0;
    for (var i = 0; i < data.length; i++) {
      if (typeof data[i] === 'number' && chart.getDataVisibility(i)) total += Math.abs(data[i]);
    }
    return total;
  }

  if (meta.tooltip === 'series') {
    callbacks.label = function (ctx) {
      var v = meta.horizontal ? ctx.parsed.x : ctx.parsed.y;
      var name = ctx.dataset.label;
      return (name ? name + ': ' : '') + formatValue(v);
    };
  } else if (meta.tooltip === 'share') {
    callbacks.label = function (ctx) {
      var total = visibleTotal(ctx.chart, ctx.datasetIndex);
      var share = total ? Math.abs(ctx.parsed) / total : 0;
      return ctx.label + ': ' + formatValue(ctx.parsed) + ' (' + formatPercent(share) + ')';
    };
  } else if (meta.tooltip === 'radial') {
    callbacks.label = function (ctx) {
      var name = ctx.dataset.label;
      return (name ? name + ': ' : '') + formatValue(ctx.parsed.r);
    };
  } else if (meta.tooltip === 'polar') {
    callbacks.label = function (ctx) {
      return ctx.label + ': ' + formatValue(ctx.parsed.r);
    };
  } else if (meta.tooltip === 'point') {
    callbacks.title = function (items) {
      var raw = items.length ? items[0].raw : null;
      return raw && raw.label ? String(raw.label) : '';
    };
    callbacks.label = function (ctx) {
      var raw = ctx.raw || {};
      var text = (ctx.dataset.label ? ctx.dataset.label + ': ' : '') +
        '(' + localize(ctx.parsed.x, 0, 4) + ', ' + localize(ctx.parsed.y, 0, 4) + ')';
      if (typeof raw.size === 'number') {
        text += '  ' + (meta.sizeLabel || 'size') + ' ' + localize(raw.size, 0, 4);
      }
      return text;
    };
  }

  // ---- series identity: tooltip keys and legend ------------------------------
  // meta.marks says what each series (or slice) looks like, so keys can mirror
  // the mark in its solid colour even where the fill itself is a faint wash.
  var legend = meta.marks;
  if (legend) {
    callbacks.labelColor = function (ctx) {
      var c = legend.colors[legend.mode === 'slices' ? ctx.dataIndex : ctx.datasetIndex];
      return { borderColor: c, backgroundColor: c, borderWidth: 0 };
    };
    callbacks.labelPointStyle = function () {
      return { pointStyle: 'circle', rotation: 0 };
    };
  }
  if (legend && plugins.legend && plugins.legend.display !== false) {
    var labels = (plugins.legend.labels = plugins.legend.labels || {});
    if (legend.mode === 'slices') {
      // One entry per slice. A slice too small to carry its own share label
      // gets the share beside its name instead, so no value goes missing.
      labels.generateLabels = function (chart) {
        var names = chart.data.labels || [];
        var total = visibleTotal(chart, 0);
        var data = (chart.data.datasets[0] && chart.data.datasets[0].data) || [];
        var ink = chart.legend.options.labels.color;
        return names.map(function (name, i) {
          var text = String(name);
          var share = total ? Math.abs(data[i]) / total : 0;
          var onSlice = meta.valueLabels && meta.valueLabels.mode === 'slice' && share >= meta.valueLabels.minShare;
          var figure = '';
          if (legend.legendValue === 'value') figure = formatValue(data[i]);
          else if (legend.legendValue === 'share' && !onSlice) figure = formatPercent(share);
          if (figure && chart.getDataVisibility(i)) text += '  ' + figure;
          return {
            text: text,
            fillStyle: legend.colors[i],
            strokeStyle: legend.colors[i],
            lineWidth: 0,
            fontColor: ink,
            pointStyle: 'rectRounded',
            hidden: !chart.getDataVisibility(i),
            index: i,
          };
        });
      };
    } else if (legend.mode === 'series') {
      // Keys mirror the mark: a short stroke for lines, a swatch for fills.
      var base = d.plugins.legend.labels.generateLabels;
      labels.generateLabels = function (chart) {
        return base(chart).map(function (item) {
          var i = item.datasetIndex;
          var ds = chart.data.datasets[i] || {};
          var color = legend.colors[i];
          if (legend.keys[i] === 'line') {
            item.pointStyle = 'line';
            item.strokeStyle = color;
            item.lineWidth = 2;
            item.lineDash = ds.borderDash || [];
          } else if (legend.keys[i] === 'point') {
            item.pointStyle = ds.pointStyle || 'circle';
            item.fillStyle = color;
            item.strokeStyle = color;
            item.lineWidth = 0;
          } else {
            item.pointStyle = 'rectRounded';
            item.fillStyle = color;
            item.strokeStyle = color;
            item.lineWidth = 0;
          }
          return item;
        });
      };
      // `order` is used to draw lines over bars; keep the caller's sequence.
      labels.sort = function (a, b) {
        return a.datasetIndex - b.datasetIndex;
      };
      tooltip.itemSort = function (a, b) {
        return a.datasetIndex - b.datasetIndex;
      };
    }
  }

  // ---- drawing plugins ------------------------------------------------------
  var extra = [];

  if (meta.background) {
    extra.push({
      id: 'gmBackground',
      beforeDraw: function (chart) {
        var ctx = chart.ctx;
        ctx.save();
        ctx.fillStyle = meta.background;
        ctx.fillRect(0, 0, chart.width, chart.height);
        ctx.restore();
      },
    });
  }

  if (meta.legendGap && plugins.legend && plugins.legend.display !== false) {
    // Chart.js has no option for space between a top legend and the plot.
    extra.push({
      id: 'gmLegendGap',
      beforeInit: function (chart) {
        var box = chart.legend;
        if (!box) return;
        var fit = box.fit;
        box.fit = function () {
          fit.call(this);
          if (this.options.position === 'top') this.height += meta.legendGap;
        };
      },
    });
  }

  var vl = meta.valueLabels;
  if (vl && vl.mode === 'point') {
    // Names beside scatter points and bubbles. Largest marks are labelled
    // first; a name that would run into one already placed is left out.
    extra.push({
      id: 'gmPointLabels',
      afterDatasetsDraw: function (chart) {
        var ctx = chart.ctx;
        var area = chart.chartArea;
        var items = [];
        chart.data.datasets.forEach(function (ds, di) {
          if (!chart.isDatasetVisible(di)) return;
          chart.getDatasetMeta(di).data.forEach(function (el, i) {
            var raw = ds.data[i];
            if (!raw || !raw.label) return;
            var p = el.getProps(['x', 'y'], true);
            items.push({ text: String(raw.label), x: p.x, y: p.y, r: (el.options && el.options.radius) || 0 });
          });
        });
        items.sort(function (a, b) {
          return b.r - a.r;
        });
        var placed = [];
        ctx.save();
        ctx.font = '500 11px ' + env.font;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.fillStyle = theme.text;
        items.forEach(function (item) {
          var half = ctx.measureText(item.text).width / 2 + 3;
          // Above the mark, or below when there is no room above.
          var tries = [item.y - item.r - 10, item.y + item.r + 11];
          for (var t = 0; t < tries.length; t++) {
            var box = { left: item.x - half, right: item.x + half, top: tries[t] - 8, bottom: tries[t] + 8 };
            if (box.left < area.left - 4 || box.right > area.right + 4 || box.top < area.top - 12 || box.bottom > area.bottom + 4) continue;
            var clash = placed.some(function (other) {
              return box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top;
            });
            if (clash) continue;
            ctx.fillText(item.text, item.x, tries[t]);
            placed.push(box);
            break;
          }
        });
        ctx.restore();
      },
    });
  } else if (vl) {
    extra.push({
      id: 'gmValueLabels',
      afterDatasetsDraw: function (chart) {
        var ctx = chart.ctx;
        var area = chart.chartArea;
        ctx.save();
        ctx.font = '500 11px ' + env.font;
        ctx.textBaseline = 'middle';

        if (vl.mode === 'slice') {
          var arcs = chart.getDatasetMeta(0).data;
          var values = chart.data.datasets[0].data;
          var total = visibleTotal(chart, 0);
          ctx.textAlign = 'center';
          arcs.forEach(function (arc, i) {
            if (!chart.getDataVisibility(i) || !total) return;
            var share = Math.abs(values[i]) / total;
            if (share < vl.minShare) return;
            var p = arc.getProps(['x', 'y', 'startAngle', 'endAngle', 'innerRadius', 'outerRadius'], true);
            var r = p.innerRadius > 0 ? (p.innerRadius + p.outerRadius) / 2 : p.outerRadius * 0.66;
            var text = formatPercent(share);
            var w = ctx.measureText(text).width;
            // Skip rather than overflow the slice.
            if ((p.endAngle - p.startAngle) * r < w + 8) return;
            if (p.innerRadius > 0 && p.outerRadius - p.innerRadius < w + 6) return;
            var mid = (p.startAngle + p.endAngle) / 2;
            ctx.fillStyle = vl.inks[i] || '#ffffff';
            ctx.fillText(text, p.x + Math.cos(mid) * r, p.y + Math.sin(mid) * r);
          });
          ctx.restore();
          return;
        }

        // Bars. Gather the labels first so a crowded chart can drop them all
        // instead of printing an overlapping row.
        var jobs = [];
        var crowded = false;
        var horizontal = !!meta.horizontal;
        var barMetas = [];
        for (var b = 0; b < chart.data.datasets.length; b++) {
          if (chart.getDatasetMeta(b).type === 'bar' && chart.isDatasetVisible(b)) barMetas.push(chart.getDatasetMeta(b));
        }
        // Room each label has: the distance to the next bar, whether that is
        // its neighbour in the same group or the next category.
        var along = function (bar) {
          return horizontal ? bar.y : bar.x;
        };
        var slot = horizontal ? area.height : area.width;
        if (barMetas.length && barMetas[0].data.length > 1) {
          slot = Math.abs(along(barMetas[0].data[1]) - along(barMetas[0].data[0]));
        }
        if (vl.mode !== 'inside' && barMetas.length > 1 && barMetas[0].data.length && barMetas[1].data.length) {
          slot = Math.min(slot, Math.abs(along(barMetas[1].data[0]) - along(barMetas[0].data[0])));
        }
        chart.data.datasets.forEach(function (ds, di) {
          var dm = chart.getDatasetMeta(di);
          if (dm.type !== 'bar' || !chart.isDatasetVisible(di)) return;
          dm.data.forEach(function (bar, i) {
            var v = ds.data[i];
            if (typeof v !== 'number' || !isFinite(v)) return;
            var p = bar.getProps(['x', 'y', 'base', 'width', 'height'], true);
            var text = formatValue(v);
            var w = ctx.measureText(text).width;
            if (vl.mode === 'inside') {
              var long = Math.abs(horizontal ? p.x - p.base : p.y - p.base);
              var thick = horizontal ? p.height : p.width;
              var fits = horizontal ? long >= w + 10 && thick >= 14 : long >= 16 && thick >= w + 6;
              if (!fits) return;
              jobs.push({
                text: text,
                x: horizontal ? (p.x + p.base) / 2 : p.x,
                y: horizontal ? p.y : (p.y + p.base) / 2,
                align: 'center',
                ink: vl.inks[di] || '#ffffff',
              });
            } else if (horizontal) {
              if (slot < 13) crowded = true;
              jobs.push({ text: text, x: p.x + (v < 0 ? -6 : 6), y: p.y, align: v < 0 ? 'right' : 'left', ink: theme.text });
            } else {
              if (w > slot - 4) crowded = true;
              jobs.push({ text: text, x: p.x, y: p.y + (v < 0 ? 10 : -9), align: 'center', ink: theme.text });
            }
          });
        });
        if (!(crowded && vl.mode !== 'inside')) {
          jobs.forEach(function (job) {
            ctx.textAlign = job.align;
            ctx.fillStyle = job.ink;
            var x = job.x;
            if (job.align === 'left') x = Math.min(x, chart.width - ctx.measureText(job.text).width - 2);
            ctx.fillText(job.text, x, Math.max(job.y, area.top - 20));
          });
        }
        ctx.restore();
      },
    });
  }

  if (env.interactive && meta.crosshair) {
    // A hairline that snaps to the hovered position, so readers aim at an x
    // value rather than at a 2px line.
    extra.push({
      id: 'gmCrosshair',
      beforeDatasetsDraw: function (chart) {
        var active = chart.tooltip && chart.tooltip.getActiveElements ? chart.tooltip.getActiveElements() : [];
        if (!active.length) return;
        var x = active[0].element.x;
        var ctx = chart.ctx;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x, chart.chartArea.top);
        ctx.lineTo(x, chart.chartArea.bottom);
        ctx.lineWidth = 1;
        ctx.strokeStyle = theme.axis;
        ctx.stroke();
        ctx.restore();
      },
    });
  }

  if (meta.annotations && meta.annotations.length) {
    // Threshold lines and bands. Bands sit behind the data, lines and their
    // labels above it. Labels are text-coloured on a surface halo; the line
    // or band carries the colour.
    var scaleFor = function (chart, a) {
      return chart.scales[a.scale] || null;
    };
    var span = function (chart, a, scale) {
      var vertical = scale.axis === 'y';
      var area = chart.chartArea;
      var p0 = scale.getPixelForValue(a.from != null ? a.from : a.value);
      var p1 = scale.getPixelForValue(a.to != null ? a.to : a.value);
      return vertical
        ? { x0: area.left, x1: area.right, y0: Math.min(p0, p1), y1: Math.max(p0, p1), vertical: true }
        : { x0: Math.min(p0, p1), x1: Math.max(p0, p1), y0: area.top, y1: area.bottom, vertical: false };
    };
    var clip = function (chart, ctx) {
      var area = chart.chartArea;
      ctx.beginPath();
      ctx.rect(area.left, area.top, area.right - area.left, area.bottom - area.top);
      ctx.clip();
    };
    extra.push({
      id: 'gmAnnotations',
      beforeDatasetsDraw: function (chart) {
        var ctx = chart.ctx;
        ctx.save();
        clip(chart, ctx);
        meta.annotations.forEach(function (a) {
          if (a.from == null) return;
          var scale = scaleFor(chart, a);
          if (!scale) return;
          var s = span(chart, a, scale);
          ctx.globalAlpha = 0.13;
          ctx.fillStyle = a.color;
          ctx.fillRect(s.x0, s.y0, s.x1 - s.x0, s.y1 - s.y0);
        });
        ctx.restore();
      },
      afterDatasetsDraw: function (chart) {
        var ctx = chart.ctx;
        var area = chart.chartArea;
        ctx.save();
        clip(chart, ctx);
        meta.annotations.forEach(function (a) {
          if (a.from != null) return;
          var scale = scaleFor(chart, a);
          if (!scale) return;
          var s = span(chart, a, scale);
          ctx.beginPath();
          if (s.vertical) {
            ctx.moveTo(area.left, s.y0);
            ctx.lineTo(area.right, s.y0);
          } else {
            ctx.moveTo(s.x0, area.top);
            ctx.lineTo(s.x0, area.bottom);
          }
          ctx.setLineDash(a.dashed === false ? [] : [6, 4]);
          ctx.lineWidth = 2;
          ctx.strokeStyle = a.color;
          ctx.stroke();
          ctx.setLineDash([]);
        });
        ctx.restore();
        ctx.save();
        ctx.font = '600 11px ' + env.font;
        ctx.lineJoin = 'round';
        meta.annotations.forEach(function (a) {
          if (!a.label) return;
          var scale = scaleFor(chart, a);
          if (!scale) return;
          var s = span(chart, a, scale);
          var x;
          var y;
          if (s.vertical) {
            ctx.textAlign = 'right';
            ctx.textBaseline = 'bottom';
            x = area.right - 4;
            y = (a.from != null ? s.y0 + 15 : s.y0 - 3);
            if (a.from != null) ctx.textBaseline = 'alphabetic';
          } else {
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            x = (a.from != null ? s.x0 : s.x0) + 4;
            y = area.top + 4;
          }
          if (y < area.top + 12 && s.vertical && a.from == null) {
            ctx.textBaseline = 'top';
            y = s.y0 + 3;
          }
          ctx.lineWidth = 3;
          ctx.strokeStyle = theme.surface;
          ctx.strokeText(a.label, x, y);
          ctx.fillStyle = theme.text;
          ctx.fillText(a.label, x, y);
        });
        ctx.restore();
      },
    });
  }

  config.plugins = (config.plugins || []).concat(extra);
  return { formatValue: formatValue, formatPercent: formatPercent };
}
