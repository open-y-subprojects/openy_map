/**
 * Behaviors for the 'Today's hours' functionality.
 */
(function (Drupal) {
  Drupal.behaviors.today_hours = {
    /**
     * Used to track the setInveral.
     */
    refreshTimer: false,

    /**
     * @returns {string}
     */
    getDayOfWeek: function (tz) {
      // ISO day of week. returns a string of day of week, e.g. Mon, Tue, etc.
      return window.moment().tz(tz).format('ddd');
    },

    /**
     * @returns {string}
     */
    getDate: function (tz) {
      return window.moment().tz(tz).format('YYYY-MM-DD');
    },

    /**
     * Primary method for updating the today hours.
     */
    updateTodayHours: function (todayHours) {
      const article = todayHours.closest('article.node');
      const nid = article ? article.getAttribute('data-openy-map-location-id') : null;
      if (typeof drupalSettings.lb_branch_hours_blocks === 'undefined') {
        drupalSettings.lb_branch_hours_blocks = {};
      }

      const hoursData = (drupalSettings.lb_branch_hours_blocks.branch_hours || {})[nid] || {};
      const tz = (drupalSettings.lb_branch_hours_blocks.tz || 'America/New York').replace(/ /g, '_');

      if (Object.keys(hoursData).length) {
        const todayString = Drupal.behaviors.today_hours.getDate(tz);
        const dayOfWeek = Drupal.behaviors.today_hours.getDayOfWeek(tz);
        // Holidays and other day exceptions will come later.
        const exceptions = drupalSettings.lb_branch_hours_blocks.exceptions || {};
        const hours = typeof exceptions[todayString] !== 'undefined' ? exceptions[todayString] : hoursData[dayOfWeek];

        if (typeof hours !== 'undefined') {
          todayHours.innerHTML = hours;
        }
      }
    },

    /**
     * Drupal behavior attach.
     *
     * @param context
     * @param settings
     */
    attach: function (context, settings) {
      const onceClass = 'refresh-interval-set';

      document.querySelectorAll('.hours .field-branch-hours').forEach((element) => {
        // Bail out if there's already refresh action set.
        if (element.classList.contains(onceClass)) {
          return;
        }

        // This will ensure that if people leave the tab open or the page comes back
        // into memory on a phone the hour will always be correct.
        this.refreshTimer = setInterval(() => this.updateTodayHours(element), 60 * 1000);

        // Run for the first time.
        this.updateTodayHours(element);
        element.classList.add(onceClass);
      });
    }

  };
})(Drupal);
