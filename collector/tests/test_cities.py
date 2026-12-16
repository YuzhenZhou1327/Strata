import unittest

from collector.src.cities import select_search_cities


class CitySelectionTest(unittest.TestCase):
    def test_mapped_preferences_without_unmapped_do_not_add_config_cities(self):
        self.assertEqual(
            select_search_cities(["上海", "深圳", "远程"], ["010", "050020"]),
            (["020", "050090"], [], "preferences"),
        )

    def test_remote_only_falls_back_to_config_cities(self):
        self.assertEqual(
            select_search_cities(["远程", "remote"], ["010", "020"]),
            (["010", "020"], [], "config"),
        )

    def test_unmapped_city_merges_config_fallback_dedup_and_order(self):
        self.assertEqual(
            select_search_cities(["深圳", "西安"], ["020", "050090", "029", "020"]),
            (["050090", "020", "029"], ["西安"], "preferences"),
        )
        self.assertEqual(
            select_search_cities(["西安"], ["020", "020"]),
            (["020"], ["西安"], "config"),
        )
        self.assertEqual(
            select_search_cities(["上海", "远程"], ["020", "029"]),
            (["020"], [], "preferences"),
        )

    def test_numeric_city_code_preference_is_kept_for_search(self):
        self.assertEqual(
            select_search_cities(["050090"], ["020"]),
            (["050090"], [], "preferences"),
        )


if __name__ == "__main__":
    unittest.main()
