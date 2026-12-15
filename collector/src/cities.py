"""城市名 ↔ 猎聘城市码。

猎聘的城市码不对外公开，这里只收录**逐个实测过**的码（搜索结果确实落在该城市）。
偏好抽屉里的目标城市是用户意图的唯一来源；采集配置里的城市码只在偏好里
没有可搜索的城市时兜底，避免「偏好选了深圳、实际却只搜北京上海」这种隐形错配。
"""

CITY_NAMES: dict[str, str] = {
    "010": "北京",
    "020": "上海",
    "050020": "广州",
    "050090": "深圳",
    "060020": "南京",
    "070020": "杭州",
}
CITY_CODES: dict[str, str] = {name: code for code, name in CITY_NAMES.items()}

# 「远程」是工作方式偏好，不是城市；按城市搜不到「远程」，它只参与地点过滤。
NON_CITY_LOCATIONS = {"远程", "remote"}


def cities_from_locations(locations: list[str]) -> tuple[list[str], list[str]]:
    """把偏好里的目标城市映射成猎聘城市码。

    返回 (codes, unmapped)：codes 按偏好顺序去重；unmapped 是既没收录也不是
    「远程」的城市名，调用方要把它写进采集报告，让用户知道这座城市没被搜。
    """
    codes: list[str] = []
    unmapped: list[str] = []
    for raw in locations:
        name = (raw or "").strip()
        if not name or name.lower() in NON_CITY_LOCATIONS:
            continue
        code = CITY_CODES.get(name)
        if code is None:
            # 用户可能直接填了城市码（数字），原样透传
            if name.isdigit():
                code = name
            else:
                unmapped.append(name)
                continue
        if code not in codes:
            codes.append(code)
    return codes, unmapped


def city_name(code: str) -> str:
    """城市码 → 展示名；未收录的码原样返回，方便用户对照采集配置。"""
    return CITY_NAMES.get(code, code)
